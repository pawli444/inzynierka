import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import {
  ServiceUnavailableError,
  ValidationError,
  logger as defaultLogger,
} from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import type { CheckoutLogger } from './checkout.ts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { PaymentProvider } from './stripe.ts';
import { observeRefund } from './refunds.ts';
import { verifySavedMethod } from './mandate.ts';
import { observeRenewalIntent } from './renewal-payment.ts';

const verifier = new Stripe('sk_test_signature_verification_only');
const REFUND_ALERT_PLN = 100_000;
const FAILED_ATTEMPT_ALERT_COUNT = 6;
const FAILED_ATTEMPT_WINDOW_MS = 24 * 60 * 60 * 1000;
const supportedEvents = [
  'checkout.session.completed',
  'checkout.session.expired',
  'payment_intent.payment_failed',
  'charge.refunded',
] as const;
export type StripeObservation = Pick<Stripe.Event, 'id' | 'type' | 'created' | 'livemode' | 'data'>;
export function verifyWebhook(
  body: Buffer,
  signature: string | undefined,
  secret: string | undefined,
) {
  if (!secret) throw new ServiceUnavailableError('Webhook Stripe nie jest skonfigurowany');
  if (!signature || !Buffer.isBuffer(body)) throw new ValidationError('Brak podpisu Stripe');
  try {
    const event = verifier.webhooks.constructEvent(body, signature, secret);
    if (event.livemode) throw new Error('Live events forbidden');
    return event;
  } catch {
    throw new ValidationError('Nieprawidłowy podpis lub tryb zdarzenia Stripe');
  }
}

/** Used by the webhook; reconciliation can call the same session path with a stable observation ID. */
export async function applyStripeEvent(
  db: PrismaClient,
  stripe: PaymentProvider,
  event: StripeObservation,
  correlationId: string,
  logger: CheckoutLogger = defaultLogger,
  verifiedSession?: Stripe.Checkout.Session,
) {
  const object = event.data.object;
  if (
    [
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
      'payment_intent.canceled',
    ].includes(event.type) &&
    object.object === 'payment_intent' &&
    object.metadata?.renewalMandateId
  ) {
    if (event.livemode)
      throw new ValidationError('Płatność odnowienia wymaga trybu testowego Stripe');
    const payment = await db.payment.findUnique({ where: { id: object.metadata.paymentId || '' } });
    if (payment?.renewalMandateId) {
      if (!stripe.paymentIntents)
        throw new ServiceUnavailableError('Nie można uzgodnić odnowienia');
      const latest = await stripe.paymentIntents
        .retrieve(
          object.id,
          {},
          {
            apiVersion: payment.stripeApiVersion,
            timeout: 4000,
            maxNetworkRetries: 0,
          },
        )
        .catch(() => {
          throw new ServiceUnavailableError('Nie można uzgodnić odnowienia');
        });
      if (latest.id !== object.id)
        throw new ValidationError('Identyfikator odnowienia nie odpowiada zdarzeniu');
      await observeRenewalIntent(db, payment, latest, correlationId);
    }
    return;
  }
  if (['refund.created', 'refund.updated', 'refund.failed'].includes(event.type)) {
    if (event.livemode || object.object !== 'refund')
      throw new ValidationError('Nieprawidłowe zdarzenie zwrotu Stripe');
    await observeRefund(
      db,
      stripe,
      { id: event.id, type: event.type, refund: object },
      correlationId,
    );
    return;
  }
  const observation = supportedEvents.find((type) => type === event.type);
  if (!observation) return;
  const metadata = 'metadata' in object ? object.metadata : null;
  const reference = event.type.startsWith('checkout.session.')
    ? (object as Stripe.Checkout.Session).client_reference_id
    : null;
  const uuid = (value: string | null | undefined): value is string =>
    Boolean(value && /^[0-9a-f-]{36}$/i.test(value));
  // A shared sandbox may contain payments from other applications.
  if (!uuid(reference) && !uuid(metadata?.paymentId)) return;
  if (await db.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
  const initial = uuid(reference)
    ? await db.payment.findUnique({ where: { orderId: reference } })
    : await db.payment.findUnique({ where: { id: metadata!.paymentId } });
  if (!initial) throw new ServiceUnavailableError('Nie odnaleziono lokalnej płatności');
  const paymentId = initial.id;
  let session: Stripe.Checkout.Session | undefined;
  if (event.type.startsWith('checkout.session.')) {
    const incoming = object as Stripe.Checkout.Session;
    try {
      session =
        verifiedSession ??
        (await stripe.retrieve(
          incoming.id,
          { expand: ['payment_intent.latest_charge'] },
          { apiVersion: initial.stripeApiVersion, timeout: 4000, maxNetworkRetries: 0 },
        ));
      if (session.id !== incoming.id) throw new Error('Stripe session ID mismatch');
    } catch {
      throw new ServiceUnavailableError('Nie można uzgodnić sesji Stripe');
    }
  }
  const audit = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${paymentId}, 0))::text`;
    if (await tx.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const auditFields = { paymentId, orderId: payment.orderId, correlationId, observation };
    const mismatch = (reason = 'STRIPE_EVENT_MISMATCH') => {
      logger.error({ ...auditFields, reason }, 'Payment observation rejected');
      return new ValidationError('Zdarzenie Stripe nie zgadza się z lokalną płatnością');
    };
    if (metadata?.userId !== payment.userId || metadata?.orderId !== payment.orderId)
      throw mismatch();
    let type: 'payment.succeeded' | 'payment.expired' | 'payment.failed' | undefined;
    let status = payment.status;
    let intentId = payment.stripePaymentIntentId;
    let failureReason = payment.failureReason;
    let card: { cardLast4: string; cardBrand: string } | undefined;
    let refundAmount: number | undefined;
    if (session) {
      if (session.amount_total !== payment.amountPln) throw mismatch('STRIPE_AMOUNT_MISMATCH');
      if (
        session.livemode ||
        !session.id.startsWith('cs_test_') ||
        session.mode !== 'payment' ||
        session.client_reference_id !== payment.orderId ||
        (session.metadata?.paymentId !== undefined && session.metadata.paymentId !== payment.id) ||
        session.metadata?.userId !== payment.userId ||
        session.metadata?.orderId !== payment.orderId ||
        session.currency !== 'pln' ||
        session.expires_at * 1000 !== payment.sessionExpiresAt.getTime() ||
        (payment.stripeSessionId && payment.stripeSessionId !== session.id)
      )
        throw mismatch();
      intentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? intentId);
      const intent = session.payment_intent;
      const charge = intent && typeof intent !== 'string' ? intent.latest_charge : null;
      const details =
        charge && typeof charge !== 'string' ? charge.payment_method_details?.card : null;
      if (
        session.payment_status === 'paid' &&
        details &&
        typeof details.last4 === 'string' &&
        typeof details.brand === 'string' &&
        /^\d{4}$/.test(details.last4 ?? '') &&
        /^[a-z_]{1,32}$/.test(details.brand ?? '')
      )
        card = { cardLast4: details.last4, cardBrand: details.brand };
      if (
        session.payment_status === 'paid' &&
        session.status === 'complete' &&
        !['SUCCEEDED', 'REFUNDED'].includes(status)
      ) {
        type = 'payment.succeeded';
        status = 'SUCCEEDED';
        failureReason = null;
      } else if (
        session.status === 'expired' &&
        session.payment_status === 'unpaid' &&
        ['CREATED', 'PROCESSING', 'FAILED'].includes(status)
      ) {
        type = 'payment.expired';
        status = 'EXPIRED';
      }
      if (
        session.payment_status === 'paid' &&
        session.status === 'complete' &&
        status === 'SUCCEEDED'
      )
        await verifySavedMethod(tx, payment, session, new Date());
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = object as Stripe.PaymentIntent;
      if (intent.amount !== payment.amountPln) throw mismatch('STRIPE_AMOUNT_MISMATCH');
      if (intent.currency !== 'pln' || (intentId && intentId !== intent.id)) throw mismatch();
      intentId = intent.id;
      if (['CREATED', 'PROCESSING'].includes(status)) {
        // Serialize failed attempts for the same customer even across different payments.
        const lock = `payment-failures:${payment.userId}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
        type = 'payment.failed';
        failureReason = 'CARD_ATTEMPT_FAILED';
      }
    } else if (event.type === 'charge.refunded') {
      const charge = object as Stripe.Charge;
      const chargeIntent =
        typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : charge.payment_intent?.id;
      if (
        charge.amount !== payment.amountPln ||
        !Number.isSafeInteger(charge.amount_refunded) ||
        charge.amount_refunded < 0 ||
        charge.amount_refunded > payment.amountPln
      )
        throw mismatch('STRIPE_AMOUNT_MISMATCH');
      if (charge.currency !== 'pln' || !intentId || chargeIntent !== intentId) throw mismatch();
      if (!['SUCCEEDED', 'REFUNDED'].includes(status))
        throw new ServiceUnavailableError('Zwrot czeka na potwierdzenie płatności');
      if (charge.amount_refunded > payment.observedRefundedPln)
        refundAmount = charge.amount_refunded;
    }
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status,
        failureReason,
        stripePaymentIntentId: intentId,
        ...card,
        ...(session ? { stripeSessionId: session.id } : {}),
        ...(session && payment.status !== 'REFUNDED' ? { requiresReview: false } : {}),
        ...(type ? { eventSequence: { increment: 1 } } : {}),
        ...(event.type === 'charge.refunded'
          ? {
              observedRefundedPln: Math.max(
                payment.observedRefundedPln,
                (object as Stripe.Charge).amount_refunded,
              ),
            }
          : {}),
      },
    });
    if (type) {
      const id = randomUUID();
      const timestamp = new Date(event.created * 1000).toISOString();
      const payload = {
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        sessionId: updated.stripeSessionId,
        amount: payment.amountPln,
        currency: payment.currency,
        ...(type === 'payment.succeeded' ? { paidAt: timestamp } : {}),
        ...(type === 'payment.expired' ? { expiredAt: timestamp } : {}),
      };
      const envelope = eventEnvelopeSchema.parse({
        eventId: id,
        type,
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId,
        producer: 'payments-service',
        payload,
      });
      await tx.outboxEvent.create({
        data: {
          id,
          type,
          aggregateId: payment.id,
          sequence: updated.eventSequence,
          payload: { ...envelope, payload },
        },
      });
    }
    await tx.processedWebhook.create({ data: { stripeEventId: event.id, type: event.type } });
    const failedAttempts =
      type === 'payment.failed'
        ? await tx.outboxEvent.count({
            where: {
              type,
              createdAt: { gte: new Date(Date.now() - FAILED_ATTEMPT_WINDOW_MS) },
              payload: { path: ['payload', 'userId'], equals: payment.userId },
            },
          })
        : undefined;
    return { ...auditFields, userId: payment.userId, status, type, failedAttempts, refundAmount };
  });
  if (!audit) return;
  const { failedAttempts, refundAmount, ...fields } = audit;
  logger.info(fields, 'Payment observation recorded');
  if (failedAttempts === FAILED_ATTEMPT_ALERT_COUNT)
    logger.error({ ...fields, failedAttempts }, 'Payment failure threshold reached');
  if (refundAmount !== undefined && refundAmount > REFUND_ALERT_PLN)
    logger.error({ ...fields, refundAmount }, 'Large payment refund observed');
}
