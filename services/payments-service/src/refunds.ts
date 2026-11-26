import { randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { z } from 'zod';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import {
  AppError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '@nutriplan/common';
import type {
  Payment,
  Prisma,
  PrismaClient,
  Refund,
  RefundStatus,
} from './generated/prisma/client.ts';
import type { PaymentProvider } from './stripe.ts';

const activeRefundStatuses: RefundStatus[] = ['REQUESTED', 'PENDING', 'SUCCEEDED'];
const providerStatuses = {
  pending: 'PENDING',
  requires_action: 'PENDING',
  succeeded: 'SUCCEEDED',
  failed: 'FAILED',
  canceled: 'CANCELED',
} as const;
const retryWindowMs = 23 * 60 * 60 * 1000;
export const refundBody = z.union([
  z.object({ amountPln: z.number().int().positive() }).strict(),
  z.object({ full: z.literal(true) }).strict(),
]);

export async function lockPayment(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
  const payment = await tx.payment.findUnique({ where: { id } });
  if (!payment) throw new NotFoundError('Płatność nie istnieje');
  return payment;
}

async function confirmedTotal(tx: Prisma.TransactionClient, paymentId: string) {
  return (
    (
      await tx.refund.aggregate({
        where: { paymentId, status: 'SUCCEEDED' },
        _sum: { amountPln: true },
      })
    )._sum.amountPln ?? 0
  );
}

function reviewRequired() {
  return new AppError('Zwrot wymaga uzgodnienia ze Stripe', {
    statusCode: 409,
    code: 'REFUND_REQUIRES_REVIEW',
  });
}

async function reserveRefund(
  db: PrismaClient,
  id: string,
  requestKey: string,
  actorId: string,
  amount: number | undefined,
  now: Date,
  compensation: boolean,
) {
  return db.$transaction(async (tx) => {
    const payment = await lockPayment(tx, id);
    const previous = await tx.refund.findUnique({
      where: { paymentId_requestKey: { paymentId: id, requestKey } },
    });
    if (previous) {
      if (previous.requestedAmountPln !== (amount ?? null))
        throw new ConflictError('Klucz należy już do żądania zwrotu o innej kwocie');
      return { refund: previous, payment, replayed: true };
    }
    const closure = await tx.checkoutClosure.findUnique({ where: { orderId: payment.orderId } });
    if (compensation) {
      if (closure?.compensationKey !== requestKey || closure.compensationActorId !== actorId)
        throw new ConflictError('Brak potwierdzenia kompensacji');
      const unsettled = await tx.refund.count({
        where: { paymentId: id, status: { in: ['REQUESTED', 'PENDING'] } },
      });
      if (unsettled) throw new ConflictError('Wcześniejszy zwrot czeka na potwierdzenie');
    } else if (closure?.compensationKey && closure.compensationNextAt && !closure.compensatedAt) {
      throw new ConflictError('Trwa automatyczny zwrot po anulowaniu');
    }
    if (payment.status === 'REFUNDED') throw new ValidationError('Płatność została już zwrócona');
    if (
      payment.status !== 'SUCCEEDED' ||
      !payment.stripePaymentIntentId ||
      (!payment.stripeSessionId && !payment.renewalMandateId)
    )
      throw new ConflictError('Zwrot wymaga potwierdzonej płatności');
    if (payment.requiresReview || payment.observedRefundedPln > (await confirmedTotal(tx, id)))
      throw reviewRequired();
    const { _sum } = await tx.refund.aggregate({
      where: { paymentId: id, status: { in: activeRefundStatuses } },
      _sum: { amountPln: true },
    });
    const available = payment.amountPln - (_sum.amountPln ?? 0);
    const amountPln = amount ?? available;
    if (amountPln <= 0 || amountPln > available)
      throw new ValidationError('Zwrot przekracza pozostałą kwotę płatności');
    const refund = await tx.refund.create({
      data: {
        paymentId: id,
        requestKey,
        requestedBy: actorId,
        requestedAmountPln: amount,
        amountPln,
        retryUntil: new Date(now.getTime() + retryWindowMs),
        status: 'REQUESTED',
        createdAt: now,
      },
    });
    return { refund, payment, replayed: false };
  });
}

function stripeId(value: string | { id: string } | null) {
  return typeof value === 'string' ? value : value?.id;
}

/** Caller holds the same payment lock as the checkout webhook. */
async function recordObservation(
  tx: Prisma.TransactionClient,
  payment: Payment,
  remote: Stripe.Refund,
  correlationId: string,
  observedAt: Date,
  expectedId?: string,
) {
  const status = providerStatuses[remote.status as keyof typeof providerStatuses];
  if (
    !/^re_[a-zA-Z0-9_]+$/.test(remote.id) ||
    !Object.hasOwn(providerStatuses, remote.status ?? '') ||
    remote.currency !== payment.currency.toLowerCase() ||
    !payment.stripePaymentIntentId ||
    (!payment.stripeSessionId && !payment.renewalMandateId) ||
    stripeId(remote.payment_intent) !== payment.stripePaymentIntentId ||
    !Number.isSafeInteger(remote.amount) ||
    remote.amount <= 0 ||
    remote.amount > payment.amountPln
  )
    throw new ValidationError('Odpowiedź Stripe nie zgadza się z płatnością');
  if (!['SUCCEEDED', 'REFUNDED'].includes(payment.status))
    throw new ServiceUnavailableError('Płatność czeka na uzgodnienie ze Stripe');

  const [byProvider, byRequest] = await Promise.all([
    tx.refund.findUnique({ where: { stripeRefundId: remote.id } }),
    remote.metadata?.refundId
      ? tx.refund.findUnique({ where: { id: remote.metadata.refundId } })
      : null,
  ]);
  const previous = byRequest ?? byProvider;
  if (
    (expectedId && byRequest?.id !== expectedId) ||
    (remote.metadata?.refundId && !byRequest) ||
    (byRequest && byProvider && byRequest.id !== byProvider.id) ||
    (previous &&
      (previous.paymentId !== payment.id ||
        previous.amountPln !== remote.amount ||
        (previous.stripeRefundId !== null && previous.stripeRefundId !== remote.id)))
  )
    throw new ValidationError('Odpowiedź Stripe nie zgadza się z rezerwacją zwrotu');
  if (previous?.providerObservedAt && previous.providerObservedAt > observedAt) return previous;
  if (previous?.status === 'SUCCEEDED' && status !== 'SUCCEEDED') {
    if (status === 'FAILED' || status === 'CANCELED')
      await tx.payment.update({ where: { id: payment.id }, data: { requiresReview: true } });
    return previous;
  }
  if ((previous?.status === 'FAILED' || previous?.status === 'CANCELED') && status === 'PENDING')
    return previous;

  const fields = { stripeRefundId: remote.id, status, providerObservedAt: observedAt };
  const refund = previous
    ? await tx.refund.update({ where: { id: previous.id }, data: fields })
    : await tx.refund.create({
        data: { paymentId: payment.id, amountPln: remote.amount, ...fields },
      });
  const total = await confirmedTotal(tx, payment.id);
  if (total > payment.amountPln)
    throw new ConflictError('Suma potwierdzonych zwrotów przekracza płatność');
  if (total === payment.amountPln && payment.status === 'SUCCEEDED') {
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUNDED', eventSequence: { increment: 1 } },
    });
    const eventId = randomUUID();
    const event = eventEnvelopeSchema.parse({
      eventId,
      type: 'payment.refunded',
      version: 1,
      occurredAt: observedAt.toISOString(),
      correlationId,
      producer: 'payments-service',
      payload: {
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        sessionId: payment.stripeSessionId,
        ...(payment.renewalMandateId ? { paymentIntentId: payment.stripePaymentIntentId } : {}),
        amount: total,
        currency: payment.currency,
        refundedAt: observedAt.toISOString(),
      },
    });
    await tx.outboxEvent.create({
      data: {
        id: eventId,
        type: event.type,
        aggregateId: payment.id,
        sequence: updated.eventSequence,
        payload: event as Prisma.InputJsonValue,
      },
    });
  }
  return refund;
}

async function sendRefund(
  db: PrismaClient,
  provider: NonNullable<PaymentProvider['refunds']>,
  payment: Payment,
  refund: Refund,
  correlationId: string,
  clock: () => Date,
) {
  if (!['REQUESTED', 'PENDING'].includes(refund.status)) return refund;
  const observedAt = clock();
  const options = { apiVersion: payment.stripeApiVersion, timeout: 3500, maxNetworkRetries: 0 };
  if (
    !refund.stripeRefundId &&
    (!refund.retryUntil ||
      refund.retryUntil <= observedAt ||
      payment.status !== 'SUCCEEDED' ||
      payment.requiresReview)
  )
    throw reviewRequired();
  await db.refund.updateMany({
    where: {
      id: refund.id,
      OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: observedAt } }],
    },
    data: { lastAttemptAt: observedAt },
  });
  let remote: Stripe.Refund;
  try {
    remote = refund.stripeRefundId
      ? await provider.retrieve(refund.stripeRefundId, {}, options)
      : await provider.create(
          {
            amount: refund.amountPln,
            payment_intent: payment.stripePaymentIntentId!,
            metadata: { refundId: refund.id },
          },
          { ...options, idempotencyKey: `nutriplan-refund-${refund.id}` },
        );
  } catch {
    throw new ServiceUnavailableError('Wynik zwrotu nieznany. Ponów z tym samym kluczem');
  }
  return db.$transaction(async (tx) => {
    const current = await lockPayment(tx, payment.id);
    return recordObservation(tx, current, remote, correlationId, observedAt, refund.id);
  });
}

export async function issueRefund({
  db,
  stripe,
  paymentId,
  requestKey,
  actorId,
  amount,
  correlationId,
  clock = () => new Date(),
  compensation = false,
}: {
  db: PrismaClient;
  stripe: PaymentProvider;
  paymentId: string;
  requestKey: string;
  actorId: string;
  amount?: number;
  correlationId: string;
  clock?: () => Date;
  compensation?: boolean;
}) {
  if (!stripe.refunds) throw new ServiceUnavailableError('Zwroty są niedostępne');
  const { payment, refund, replayed } = await reserveRefund(
    db,
    paymentId,
    requestKey,
    actorId,
    amount,
    clock(),
    compensation,
  );
  const result = await sendRefund(db, stripe.refunds, payment, refund, correlationId, clock);
  return {
    replayed,
    data: {
      id: result.id,
      paymentId,
      stripeRefundId: result.stripeRefundId,
      status: result.status,
      amountPln: result.amountPln,
      currency: payment.currency,
    },
  };
}

export async function observeRefund(
  db: PrismaClient,
  stripe: PaymentProvider,
  event: { id: string; type: string; refund: Stripe.Refund },
  correlationId: string,
) {
  if (await db.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
  const intentId = stripeId(event.refund.payment_intent);
  if (!intentId) return;
  const payment = await db.payment.findUnique({ where: { stripePaymentIntentId: intentId } });
  if (!payment) {
    if (event.refund.metadata?.refundId)
      throw new ServiceUnavailableError('Brak lokalnej płatności powiązanej ze zwrotem');
    return;
  }
  const observedAt = new Date();
  let remote: Stripe.Refund;
  try {
    if (!stripe.refunds) throw new Error();
    remote = await stripe.refunds.retrieve(
      event.refund.id,
      {},
      {
        apiVersion: payment.stripeApiVersion,
        timeout: 3500,
        maxNetworkRetries: 0,
      },
    );
  } catch {
    throw new ServiceUnavailableError('Nie można uzgodnić zwrotu Stripe');
  }
  if (remote.id !== event.refund.id)
    throw new ValidationError('Stripe zwrócił niezgodny identyfikator zwrotu');
  await db.$transaction(async (tx) => {
    const current = await lockPayment(tx, payment.id);
    if (await tx.processedWebhook.findUnique({ where: { stripeEventId: event.id } })) return;
    await recordObservation(tx, current, remote, correlationId, observedAt);
    await tx.processedWebhook.create({ data: { stripeEventId: event.id, type: event.type } });
  });
}

export async function reconcileRefunds(db: PrismaClient, stripe: PaymentProvider) {
  const provider = stripe.refunds;
  if (!provider) return;
  const now = new Date();
  // Bound the work and prefer records checked least recently.
  const refunds = await db.refund.findMany({
    where: {
      OR: [
        { status: 'REQUESTED', retryUntil: { gt: now } },
        { status: 'PENDING', stripeRefundId: { not: null } },
      ],
    },
    orderBy: [{ lastAttemptAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: 20,
    include: { payment: true },
  });
  for (const refund of refunds) {
    try {
      await sendRefund(db, provider, refund.payment, refund, randomUUID(), () => new Date());
    } catch {
      // Keep the reservation; Stripe may already have accepted the request.
      await db.refund.updateMany({
        where: {
          id: refund.id,
          status: { in: ['REQUESTED', 'PENDING'] },
          OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: now } }],
        },
        data: { lastAttemptAt: now },
      });
    }
  }
}
