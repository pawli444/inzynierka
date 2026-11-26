import { createHash } from 'node:crypto';
import { z } from 'zod';
import { orderStatusSchema } from '@nutriplan/contracts';
import { ConflictError, ServiceUnavailableError, logger as defaultLogger } from '@nutriplan/common';
import type Stripe from 'stripe';
import type { PaymentsConfig } from './config.ts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { PaymentProvider } from './stripe.ts';
import { intentHash, lockCheckout, validateSession, type CheckoutLogger } from './checkout.ts';
import { applyStripeEvent } from './webhook.ts';
import { cancelRenewalIntent } from './renewal-payment.ts';

const cancellationOrder = z.object({
  data: z.object({
    id: z.uuid(),
    userId: z.uuid(),
    totalPln: z.number().int().positive(),
    currency: z.literal('PLN'),
    status: orderStatusSchema,
    cancellation: z.object({ actorId: z.uuid() }).nullable(),
  }),
});

export async function loadCancellationOrder(
  config: PaymentsConfig,
  id: string,
  correlationId: string,
  fetchImpl = fetch,
) {
  try {
    const response = await fetchImpl(new URL(`/internal/orders/${id}`, config.ordersUrl), {
      headers: { 'X-Service-Token': config.serviceToken, 'X-Correlation-Id': correlationId },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error();
    const order = cancellationOrder.parse(await response.json()).data;
    if (order.id !== id) throw new Error();
    return order;
  } catch {
    throw new ServiceUnavailableError('Nie można sprawdzić dyspozycji anulowania zamówienia');
  }
}

export async function closeCheckout({
  db,
  config,
  stripe,
  orderId,
  correlationId,
  fetchImpl,
  now = () => new Date(),
  logger = defaultLogger,
}: {
  db: PrismaClient;
  config: PaymentsConfig;
  stripe: PaymentProvider;
  orderId: string;
  correlationId: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  logger?: CheckoutLogger;
}) {
  const order = await loadCancellationOrder(config, orderId, correlationId, fetchImpl);
  if (
    !order.cancellation ||
    !['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'CANCELLED', 'REFUNDED'].includes(order.status)
  )
    throw new ConflictError('Brak dyspozycji anulowania zamówienia');
  const initial = await db.$transaction(async (tx) => {
    await lockCheckout(tx, orderId);
    await tx.checkoutClosure.upsert({ where: { orderId }, create: { orderId }, update: {} });
    return tx.payment.findUnique({ where: { orderId } });
  });
  const proof = {
    orderId,
    userId: order.userId,
    amountPln: order.totalPln,
    currency: order.currency,
  };
  if (!initial) {
    if (order.status === 'PAID' || order.status === 'CONFIRMED')
      throw new ConflictError('Brak płatności dla opłaconego zamówienia');
    return { ...proof, status: 'NO_INTENT' as const, paymentId: null };
  }
  if (
    initial.userId !== order.userId ||
    initial.amountPln !== order.totalPln ||
    initial.currency !== order.currency ||
    intentHash(initial.sessionCreateRequest) !== initial.sessionCreateHash
  )
    throw new ConflictError('Zapisana płatność nie zgadza się z zamówieniem');

  if (initial.renewalMandateId) {
    if (!initial.stripePaymentIntentId)
      return { ...proof, status: 'NO_INTENT' as const, paymentId: null };
    const state = await cancelRenewalIntent(db, stripe, initial, correlationId);
    if (state === 'SUCCEEDED') return { ...proof, status: 'PAID' as const, paymentId: initial.id };
    if (state === 'REFUNDED' || state === 'EXPIRED')
      return { ...proof, status: state, paymentId: initial.id };
    throw new ServiceUnavailableError('Płatność odnowienia wymaga uzgodnienia przed anulowaniem');
  }

  const terminal = (payment: typeof initial) => {
    if (!payment.stripeSessionId) return;
    if (payment.status === 'EXPIRED')
      return { ...proof, status: 'EXPIRED' as const, paymentId: payment.id };
    if (payment.status === 'SUCCEEDED' && payment.stripePaymentIntentId)
      return { ...proof, status: 'PAID' as const, paymentId: payment.id };
    if (payment.status === 'REFUNDED')
      return { ...proof, status: 'REFUNDED' as const, paymentId: payment.id };
  };
  const known = terminal(initial);
  if (known) return known;
  if (!initial.stripeSessionId && (initial.requiresReview || now() >= initial.creationRetryUntil))
    throw new ConflictError('Nieznany stan sesji Stripe wymaga uzgodnienia');
  const options = { apiVersion: initial.stripeApiVersion, timeout: 3500, maxNetworkRetries: 0 };
  const fields = { expand: ['payment_intent.latest_charge'] };
  let session: Stripe.Checkout.Session;
  try {
    session = initial.stripeSessionId
      ? await stripe.retrieve(initial.stripeSessionId, fields, options)
      : await stripe.create(
          initial.sessionCreateRequest as unknown as Stripe.Checkout.SessionCreateParams,
          { ...options, idempotencyKey: initial.stripeCreateKey },
        );
  } catch {
    throw new ServiceUnavailableError('Nie udało się uzgodnić sesji Checkout');
  }
  await validateSession(db, initial, session, logger, correlationId);
  // Persist a recovered ID before another call. A timeout here must never create a different session.
  if (!initial.stripeSessionId) {
    const saved = await db.payment.updateMany({
      where: { id: initial.id, OR: [{ stripeSessionId: null }, { stripeSessionId: session.id }] },
      data: { stripeSessionId: session.id },
    });
    if (!saved.count) throw new ConflictError('Płatność ma inną sesję Stripe');
  }
  if (session.status === 'open' && session.payment_status === 'unpaid') {
    if (!stripe.expire) throw new ServiceUnavailableError('Zamykanie Checkout jest niedostępne');
    const sessionId = session.id;
    try {
      session = await stripe.expire(
        sessionId,
        {},
        {
          ...options,
          idempotencyKey: `nutriplan-close-${initial.id}`,
        },
      );
    } catch {
      try {
        // Payment may have won the race, or Stripe may have closed it before the response was lost.
        session = await stripe.retrieve(sessionId, fields, options);
      } catch {
        throw new ServiceUnavailableError('Nieznany wynik zamknięcia Checkout');
      }
    }
    if (session.id !== sessionId) throw new ConflictError('Stripe zwrócił inną sesję');
  }
  const type =
    session.status === 'expired' && session.payment_status === 'unpaid'
      ? 'checkout.session.expired'
      : session.status === 'complete' && session.payment_status === 'paid'
        ? 'checkout.session.completed'
        : undefined;
  if (!type) throw new ServiceUnavailableError('Płatność nie ma potwierdzonego stanu końcowego');
  await applyStripeEvent(
    db,
    stripe,
    {
      id:
        'close_' + createHash('sha256').update(`${initial.id}:${session.id}:${type}`).digest('hex'),
      type,
      created: Math.floor(now().getTime() / 1000),
      livemode: session.livemode,
      data: { object: session },
    },
    correlationId,
    logger,
    session,
  );
  const result = terminal(await db.payment.findUniqueOrThrow({ where: { id: initial.id } }));
  if (!result) throw new ServiceUnavailableError('Brak dowodu zamknięcia płatności');
  return result;
}
