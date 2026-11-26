import { randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { ConflictError, ServiceUnavailableError, ValidationError } from '@nutriplan/common';
import { eventEnvelopeSchema, MAX_ORDER_TOTAL_PLN } from '@nutriplan/contracts';
import { assertAmountAndDays, intentHash, loadOrder, lockCheckout } from './checkout.ts';
import type { PaymentsConfig } from './config.ts';
import type { Payment, PrismaClient } from './generated/prisma/client.ts';
import { STRIPE_API_VERSION, type PaymentProvider } from './stripe.ts';

const stripeOptions = (payment: Payment) => ({
  apiVersion: payment.stripeApiVersion,
  timeout: 4000,
  maxNetworkRetries: 0,
});
const stripeId = (value: string | { id: string } | null) =>
  typeof value === 'string' ? value : value?.id;

function storedRequest(payment: Payment) {
  if (
    !payment.renewalMandateId ||
    intentHash(payment.sessionCreateRequest) !== payment.sessionCreateHash
  )
    throw new ConflictError('Zapisana płatność odnowienia wymaga sprawdzenia');
  return payment.sessionCreateRequest as unknown as Stripe.PaymentIntentCreateParams;
}

function verifyIntent(payment: Payment, intent: Stripe.PaymentIntent) {
  const request = storedRequest(payment);
  if (
    !/^pi_[A-Za-z0-9_]+$/.test(intent.id) ||
    intent.livemode !== false ||
    (payment.stripePaymentIntentId && intent.id !== payment.stripePaymentIntentId) ||
    intent.amount !== payment.amountPln ||
    intent.currency !== 'pln' ||
    stripeId(intent.customer) !== request.customer ||
    (intent.status === 'succeeded' &&
      (stripeId(intent.payment_method) !== request.payment_method ||
        intent.amount_received !== payment.amountPln)) ||
    intent.metadata?.paymentId !== payment.id ||
    intent.metadata?.orderId !== payment.orderId ||
    intent.metadata?.userId !== payment.userId ||
    intent.metadata?.renewalMandateId !== payment.renewalMandateId
  )
    throw new ValidationError('PaymentIntent nie zgadza się z zapisanym odnowieniem');
}

export async function observeRenewalIntent(
  db: PrismaClient,
  payment: Payment,
  intent: Stripe.PaymentIntent,
  correlationId: string,
  observedAt = new Date(),
) {
  verifyIntent(payment, intent);
  return db.$transaction(async (tx) => {
    await lockCheckout(tx, payment.orderId);
    const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    verifyIntent(current, intent);
    if (['SUCCEEDED', 'REFUNDED', 'EXPIRED'].includes(current.status)) return current.status;
    const state =
      intent.status === 'succeeded'
        ? 'SUCCEEDED'
        : intent.status === 'processing'
          ? 'PROCESSING'
          : intent.status === 'canceled'
            ? 'EXPIRED'
            : ['requires_action', 'requires_payment_method'].includes(intent.status)
              ? 'FAILED'
              : current.status;
    const type =
      state === current.status
        ? null
        : state === 'SUCCEEDED'
          ? 'payment.succeeded'
          : state === 'EXPIRED'
            ? 'payment.expired'
            : state === 'FAILED'
              ? 'payment.failed'
              : null;
    if (state === current.status && current.stripePaymentIntentId === intent.id)
      return current.status;
    const updated = await tx.payment.update({
      where: { id: current.id },
      data: {
        status: state,
        stripePaymentIntentId: intent.id,
        failureReason: state === 'FAILED' ? 'RENEWAL_PAYMENT_REQUIRES_ATTENTION' : null,
        ...(type ? { eventSequence: { increment: 1 } } : {}),
      },
    });
    if (type) {
      const eventId = randomUUID();
      const timestamp = observedAt.toISOString();
      const payload = {
        paymentId: current.id,
        orderId: current.orderId,
        userId: current.userId,
        amount: current.amountPln,
        currency: 'PLN',
        sessionId: null,
        paymentIntentId: intent.id,
        ...(type === 'payment.succeeded' ? { paidAt: timestamp } : {}),
        ...(type === 'payment.expired' ? { expiredAt: timestamp } : {}),
      };
      const envelope = eventEnvelopeSchema.parse({
        type,
        eventId,
        version: 1,
        correlationId,
        occurredAt: new Date().toISOString(),
        producer: 'payments-service',
        payload,
      });
      await tx.outboxEvent.create({
        data: {
          id: eventId,
          type,
          aggregateId: current.id,
          sequence: updated.eventSequence,
          payload: { ...envelope, payload },
        },
      });
    }
    return state;
  });
}

type ChargeOrder = Awaited<ReturnType<typeof loadOrder>>;
const activeRenewal = (order: ChargeOrder, now: Date) =>
  order.status === 'PENDING_PAYMENT' &&
  !order.cancellation &&
  order.renewalSubscription?.status === 'ACTIVE' &&
  Date.parse(order.startDate) >= now.getTime() + 48 * 3_600_000;

export async function chargeRenewal({
  db,
  stripe,
  config,
  orderId,
  correlationId,
  fetchImpl = fetch,
  now = () => new Date(),
}: {
  db: PrismaClient;
  stripe: PaymentProvider;
  config: PaymentsConfig;
  orderId: string;
  correlationId: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}) {
  const provider = stripe.paymentIntents;
  if (!config.subscriptionCheckoutEnabled || config.stripeMock || !provider)
    throw new ConflictError('Płatności odnowienia są niedostępne');
  const order = await loadOrder(config, orderId, correlationId, fetchImpl);
  const subscription = order.renewalSubscription;
  if (
    !subscription ||
    subscription.id !== order.renewalSubscriptionId ||
    subscription.userId !== order.userId ||
    order.totalPln > subscription.maxTotalPln ||
    order.totalPln > MAX_ORDER_TOTAL_PLN
  )
    throw new ConflictError('Zamówienie nie odpowiada zgodzie na odnowienie');
  assertAmountAndDays(order);
  const initial = await db.$transaction(async (tx) => {
    await lockCheckout(tx, orderId);
    const existing = await tx.payment.findUnique({ where: { orderId } });
    if (existing) {
      if (
        existing.renewalMandateId !== subscription.paymentMandateId ||
        existing.amountPln !== order.totalPln ||
        existing.userId !== order.userId
      )
        throw new ConflictError('Zapisana płatność dotyczy innego odnowienia');
      return existing;
    }
    if (
      !activeRenewal(order, now()) ||
      (await tx.checkoutClosure.findUnique({ where: { orderId } }))
    )
      throw new ConflictError('Odnowienie jest nieaktywne lub utraciło termin');
    const consent = await tx.paymentMandate.findUnique({
      where: { paymentId: subscription.paymentMandateId },
      include: { payment: true },
    });
    if (
      !consent?.verifiedAt ||
      !consent.stripePaymentMethodId ||
      !consent.stripeCustomerId ||
      consent.payment.userId !== order.userId ||
      consent.payment.status !== 'SUCCEEDED' ||
      consent.termsVersion !== 'weekly-v1' ||
      subscription.maxTotalPln !== consent.maxTotalPln ||
      consent.payment.orderId === order.id
    )
      throw new ConflictError('Brak dopasowanej i zweryfikowanej metody płatności');
    const id = randomUUID();
    const request: Stripe.PaymentIntentCreateParams = {
      amount: order.totalPln,
      currency: 'pln',
      customer: consent.stripeCustomerId,
      payment_method: consent.stripePaymentMethodId,
      allowed_payment_method_types: ['card'],
      metadata: {
        paymentId: id,
        orderId,
        userId: order.userId,
        renewalMandateId: consent.paymentId,
      },
    };
    const expires = new Date(Date.parse(order.startDate) - 48 * 3_600_000);
    return tx.payment.create({
      data: {
        id,
        orderId,
        userId: order.userId,
        renewalMandateId: consent.paymentId,
        amountPln: order.totalPln,
        stripeCreateKey: 'renewal:create:' + id,
        stripeApiVersion: STRIPE_API_VERSION,
        sessionCreateRequest: JSON.parse(JSON.stringify(request)),
        sessionCreateHash: intentHash(request),
        sessionExpiresAt: expires,
        creationRetryUntil: new Date(Math.min(expires.getTime(), now().getTime() + 12 * 3_600_000)),
      },
    });
  });
  if (['SUCCEEDED', 'REFUNDED', 'EXPIRED', 'FAILED'].includes(initial.status))
    return initial.status;
  const options = stripeOptions(initial);
  const freshAuthorization = async () =>
    activeRenewal(await loadOrder(config, orderId, correlationId, fetchImpl), now());
  let intent: Stripe.PaymentIntent;
  try {
    if (initial.stripePaymentIntentId)
      intent = await provider.retrieve(initial.stripePaymentIntentId, {}, options);
    else {
      if (now() >= initial.creationRetryUntil || !activeRenewal(order, now()))
        return initial.status;
      // Creation does not confirm funds. Persist the intent ID before ever requesting confirmation.
      intent = await provider.create(storedRequest(initial), {
        ...options,
        idempotencyKey: initial.stripeCreateKey,
      });
    }
  } catch {
    throw new ServiceUnavailableError('Uzgodnienie odnowienia w Stripe jest chwilowo niedostępne');
  }
  const observed = await observeRenewalIntent(db, initial, intent, correlationId);
  if (intent.status !== 'requires_confirmation' || observed !== 'CREATED') return observed;
  if (
    !(await freshAuthorization()) ||
    (await db.checkoutClosure.findUnique({ where: { orderId } }))
  ) {
    return cancelRenewalIntent(
      db,
      stripe,
      { ...initial, stripePaymentIntentId: intent.id },
      correlationId,
    );
  }
  try {
    intent = await provider.confirm(
      intent.id,
      { off_session: true },
      { ...options, idempotencyKey: 'renewal:confirm:' + initial.id },
    );
  } catch {
    try {
      intent = await provider.retrieve(intent.id, {}, options);
    } catch {
      throw new ServiceUnavailableError('Potwierdzenie odnowienia wymaga ponownego uzgodnienia');
    }
  }
  return observeRenewalIntent(db, initial, intent, correlationId);
}

export async function cancelRenewalIntent(
  db: PrismaClient,
  stripe: PaymentProvider,
  payment: Payment,
  correlationId: string,
) {
  if (!payment.stripePaymentIntentId || !stripe.paymentIntents) return payment.status;
  if (['SUCCEEDED', 'REFUNDED', 'EXPIRED'].includes(payment.status)) return payment.status;
  const options = stripeOptions(payment);
  let intent: Stripe.PaymentIntent;
  try {
    intent = await stripe.paymentIntents.cancel(
      payment.stripePaymentIntentId,
      {},
      { ...options, idempotencyKey: 'renewal:cancel:' + payment.id },
    );
  } catch {
    try {
      intent = await stripe.paymentIntents.retrieve(payment.stripePaymentIntentId, {}, options);
    } catch {
      throw new ServiceUnavailableError('Zamknięcie płatności wymaga uzgodnienia ze Stripe');
    }
  }
  return observeRenewalIntent(db, payment, intent, correlationId);
}
