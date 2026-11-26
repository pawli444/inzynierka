import { createHash, randomUUID } from 'node:crypto';
import { AppError, logger as defaultLogger } from '@nutriplan/common';
import type { Payment, PrismaClient } from './generated/prisma/client.ts';
import type { PaymentsConfig } from './config.ts';
import type { PaymentProvider } from './stripe.ts';
import { checkout, validateSession, type CheckoutLogger } from './checkout.ts';
import { applyStripeEvent, type StripeObservation } from './webhook.ts';

export const RECONCILIATION_INTERVAL_MS = 15 * 60000;

/** Keyset scan: an old open session cannot starve subsequent batches. */
export async function reconcilePayments({
  db,
  stripe,
  config,
  now = () => new Date(),
  fetchImpl,
  logger = defaultLogger,
}: {
  db: PrismaClient;
  stripe: PaymentProvider;
  config: PaymentsConfig;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  logger?: CheckoutLogger;
}) {
  const time = now();
  const totals = { checked: 0, recovered: 0, resolved: 0, review: 0, failed: 0 };
  let after = '';
  for (;;) {
    const rows = await db.payment.findMany({
      where: {
        id: { gt: after },
        renewalMandateId: null,
        status: { in: ['CREATED', 'PROCESSING'] },
        requiresReview: false,
        OR: [
          { sessionExpiresAt: { lte: time } },
          { creationStartedAt: { lte: new Date(time.getTime() - RECONCILIATION_INTERVAL_MS) } },
          { stripeSessionId: null, creationStartedAt: { lte: new Date(time.getTime() - 60000) } },
        ],
      },
      include: { mandate: true },
      orderBy: { id: 'asc' },
      take: 50,
    });
    if (!rows.length) break;
    after = rows.at(-1)!.id;
    for (const row of rows) {
      totals.checked++;
      const correlationId = randomUUID();
      try {
        let payment: Payment = row;
        if (!payment.stripeSessionId) {
          // This comparison is independent of orders-service availability.
          if (now().getTime() >= payment.creationRetryUntil.getTime()) {
            const changed = await db.payment.updateMany({
              where: {
                id: payment.id,
                stripeSessionId: null,
                status: { in: ['CREATED', 'PROCESSING'] },
                requiresReview: false,
              },
              data: { requiresReview: true, failureReason: 'CHECKOUT_CREATION_RETRY_WINDOW_ENDED' },
            });
            if (changed.count) {
              totals.review++;
              logger.error(
                { paymentId: payment.id, orderId: payment.orderId, correlationId },
                'Missing Stripe session requires review',
              );
            }
            continue;
          }
          try {
            await checkout({
              db,
              config,
              stripe,
              orderId: payment.orderId,
              userId: payment.userId,
              correlationId,
              now,
              fetchImpl,
              logger,
              recurringConsent:
                row.mandate?.termsVersion === 'weekly-v1'
                  ? {
                      termsVersion: 'weekly-v1',
                      accepted: true,
                      maxTotalPln: row.mandate.maxTotalPln,
                    }
                  : undefined,
            });
          } catch (error) {
            // Checkout saves the recovered ID before reporting a closed session.
            if (!(error instanceof AppError && error.code === 'PAYMENT_SESSION_NOT_OPEN'))
              throw error;
          }
          payment = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
          if (!payment.stripeSessionId) continue;
          totals.recovered++;
        }
        const session = await stripe.retrieve(
          payment.stripeSessionId!,
          { expand: ['payment_intent.latest_charge'] },
          { apiVersion: payment.stripeApiVersion, timeout: 4000, maxNetworkRetries: 0 },
        );
        await validateSession(db, payment, session, logger, correlationId);
        const terminal =
          session.payment_status === 'paid' && session.status === 'complete'
            ? 'completed'
            : session.status === 'expired' && session.payment_status === 'unpaid'
              ? 'expired'
              : null;
        if (!terminal) continue;
        const key = createHash('sha256')
          .update(`${payment.id}:${session.id}:${terminal}`)
          .digest('hex');
        const intent = session.payment_intent;
        const charge = intent && typeof intent !== 'string' ? intent.latest_charge : null;
        const created =
          terminal === 'expired'
            ? Math.floor(now().getTime() / 1000)
            : charge && typeof charge !== 'string'
              ? charge.created
              : Math.floor(now().getTime() / 1000);
        // A deterministic observation ID deduplicates repeated jobs; the shared
        // transaction additionally deduplicates webhook and job racing each other.
        const event: StripeObservation = {
          id: `reconcile_${key}`,
          type: `checkout.session.${terminal}`,
          created,
          livemode: session.livemode,
          data: { object: session },
        };
        await applyStripeEvent(db, stripe, event, correlationId, logger);
        const updated = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
        if (updated.status !== row.status) totals.resolved++;
        logger.info(
          {
            paymentId: payment.id,
            orderId: payment.orderId,
            status: updated.status,
            correlationId,
          },
          'Stripe payment reconciled',
        );
      } catch {
        totals.failed++;
        logger.warn(
          { paymentId: row.id, orderId: row.orderId, correlationId },
          'Payment reconciliation deferred',
        );
      }
    }
  }
  return totals;
}
