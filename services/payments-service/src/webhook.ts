import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { ServiceUnavailableError, ValidationError } from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { CheckoutClient } from './stripe.ts';

const verifier = new Stripe('sk_test_signature_verification_only');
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
  stripe: CheckoutClient,
  event: Stripe.Event,
  correlationId: string,
) {
  const object = event.data.object;
  const supported = [
    'checkout.session.completed',
    'checkout.session.expired',
    'payment_intent.payment_failed',
    'charge.refunded',
  ];
  if (!supported.includes(event.type)) return;
  const metadata = 'metadata' in object ? object.metadata : null;
  const paymentId = metadata?.paymentId;
  // A shared sandbox may contain payments from other applications.
  if (!paymentId || !/^[0-9a-f-]{36}$/i.test(paymentId)) return;
  if (await db.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
  const initial = await db.payment.findUnique({ where: { id: paymentId } });
  if (!initial) throw new ServiceUnavailableError('Nie odnaleziono lokalnej płatności');
  let session: Stripe.Checkout.Session | undefined;
  if (event.type.startsWith('checkout.session.')) {
    const incoming = object as Stripe.Checkout.Session;
    try {
      session = await stripe.retrieve(
        incoming.id,
        {},
        { apiVersion: initial.stripeApiVersion, timeout: 4000, maxNetworkRetries: 0 },
      );
    } catch {
      throw new ServiceUnavailableError('Nie można uzgodnić sesji Stripe');
    }
  }
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${paymentId}, 0))::text`;
    if (await tx.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const mismatch = () =>
      new ValidationError('Zdarzenie Stripe nie zgadza się z lokalną płatnością');
    if (metadata?.userId !== payment.userId || metadata?.orderId !== payment.orderId)
      throw mismatch();
    let type:
      'payment.succeeded' | 'payment.expired' | 'payment.failed' | 'payment.refunded' | undefined;
    let status = payment.status;
    let intentId = payment.stripePaymentIntentId;
    let failureReason = payment.failureReason;
    if (session) {
      if (
        session.livemode ||
        !session.id.startsWith('cs_test_') ||
        session.mode !== 'payment' ||
        session.client_reference_id !== payment.orderId ||
        session.metadata?.paymentId !== payment.id ||
        session.metadata?.userId !== payment.userId ||
        session.metadata?.orderId !== payment.orderId ||
        session.amount_total !== payment.amountPln ||
        session.currency !== 'pln' ||
        session.expires_at * 1000 !== payment.sessionExpiresAt.getTime() ||
        (payment.stripeSessionId && payment.stripeSessionId !== session.id)
      )
        throw mismatch();
      intentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? intentId);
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
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = object as Stripe.PaymentIntent;
      if (
        intent.amount !== payment.amountPln ||
        intent.currency !== 'pln' ||
        (intentId && intentId !== intent.id)
      )
        throw mismatch();
      intentId = intent.id;
      if (['CREATED', 'PROCESSING'].includes(status)) {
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
        charge.currency !== 'pln' ||
        !intentId ||
        chargeIntent !== intentId ||
        charge.amount_refunded > payment.amountPln
      )
        throw mismatch();
      if (
        charge.refunded &&
        charge.amount_refunded === payment.amountPln &&
        status === 'SUCCEEDED'
      ) {
        status = 'REFUNDED';
        type = 'payment.refunded';
      }
    }
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status,
        failureReason,
        stripePaymentIntentId: intentId,
        ...(session ? { stripeSessionId: session.id, requiresReview: false } : {}),
        ...(type ? { eventSequence: { increment: 1 } } : {}),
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
  });
}
