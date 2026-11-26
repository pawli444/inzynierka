import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, NotFoundError, ValidationError } from '@nutriplan/common';
import { eventEnvelopeSchema, type OrderStatus } from '@nutriplan/contracts';
import type { Prisma, PrismaClient } from './generated/prisma/client.ts';

export const nextStates: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED', 'REFUNDED'],
  PAID: ['CONFIRMED', 'CANCELLED', 'REFUNDED'],
  CONFIRMED: ['IN_PREPARATION', 'CANCELLED', 'REFUNDED'],
  IN_PREPARATION: ['OUT_FOR_DELIVERY', 'REFUNDED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'REFUNDED'],
  DELIVERED: ['REFUNDED'],
  CANCELLED: ['REFUNDED'],
  REFUNDED: [],
};
export const adminNextStates = (status: OrderStatus): readonly OrderStatus[] =>
  status === 'CONFIRMED'
    ? ['IN_PREPARATION']
    : status === 'IN_PREPARATION'
      ? ['OUT_FOR_DELIVERY']
      : [];

export type TransitionCause =
  | { kind: 'admin'; actorId: string; expectedStatus: OrderStatus }
  | { kind: 'payment'; event: unknown }
  | { kind: 'cancellation'; actorId: string; refundPaymentId?: string }
  | { kind: 'deliveries'; eventId?: string };
const invalid = (message: string) =>
  new AppError(message, { statusCode: 409, code: 'INVALID_STATE_TRANSITION' });
const succeededPayload = z.object({
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  sessionId: z.string().min(1).nullable(),
  paymentIntentId: z
    .string()
    .regex(/^pi_[A-Za-z0-9_]+$/)
    .optional(),
  amount: z.number().int().positive(),
  currency: z.literal('PLN'),
  paidAt: z.string().datetime(),
});
const expiredPayload = z.object({
  orderId: z.string().uuid(),
  sessionId: z.string().min(1).nullable(),
  paymentIntentId: z
    .string()
    .regex(/^pi_[A-Za-z0-9_]+$/)
    .optional(),
  expiredAt: z.string().datetime(),
});
const refundedPayload = succeededPayload.omit({ paidAt: true });
const hasPaymentReference = (proof: { sessionId: string | null; paymentIntentId?: string }) =>
  (proof.sessionId !== null) !== Boolean(proof.paymentIntentId);
export const cancellable = ['PENDING_PAYMENT', 'PAID', 'CONFIRMED'] satisfies OrderStatus[];

export async function lockOrder(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
}

/** The saga can call this inside its own effect + ProcessedEvent transaction (I-058). */
export async function transitionInTransaction(
  tx: Prisma.TransactionClient,
  id: string,
  to: OrderStatus,
  reason: string,
  cause: TransitionCause,
  correlationId: string,
  now = new Date(),
) {
  const normalizedReason = reason.trim();
  if (!normalizedReason || normalizedReason.length > 500)
    throw new ValidationError('Podaj powód zmiany (1–500 znaków)');
  const order = await tx.order.findUnique({ where: { id } });
  if (!order) throw new NotFoundError('Zamówienie nie istnieje');
  if (!nextStates[order.status].includes(to))
    throw invalid(`Niedozwolona zmiana ${order.status} → ${to}`);
  let sourceEventId: string | undefined;
  let actorId: string | undefined;
  if (cause.kind === 'admin') {
    if (!z.string().uuid().safeParse(cause.actorId).success)
      throw new ValidationError('Nieprawidłowy administrator');
    if (cause.expectedStatus !== order.status || !adminNextStates(order.status).includes(to))
      throw invalid('Status zmienił się lub wymaga potwierdzenia systemowego');
    const cancellation = await tx.orderCancellation.findUnique({ where: { orderId: id } });
    if (cancellation && !cancellation.completedAt)
      throw invalid('Nie można rozpocząć realizacji w trakcie anulowania');
    actorId = cause.actorId;
  } else if (cause.kind === 'cancellation') {
    const cancellation = await tx.orderCancellation.findUnique({ where: { orderId: id } });
    if (
      !cancellation ||
      cancellation.completedAt ||
      cancellation.actorId !== cause.actorId ||
      !cancellable.some((status) => status === order.status) ||
      !(to === 'CANCELLED' || to === 'REFUNDED')
    )
      throw invalid('Brak aktualnej dyspozycji anulowania');
    actorId = cause.actorId;
  } else if (cause.kind === 'payment') {
    const event = eventEnvelopeSchema.safeParse(cause.event);
    if (!event.success || event.data.producer !== 'payments-service' || event.data.version !== 1)
      throw invalid('Brak poprawnego potwierdzenia płatności');
    sourceEventId = event.data.eventId;
    if (to === 'CANCELLED') {
      const proof = expiredPayload.safeParse(event.data.payload);
      if (
        order.status !== 'PENDING_PAYMENT' ||
        event.data.type !== 'payment.expired' ||
        !proof.success ||
        !hasPaymentReference(proof.data) ||
        proof.data.orderId !== id
      )
        throw invalid('Anulowanie wymaga potwierdzenia payment.expired');
    } else if (to === 'REFUNDED') {
      const proof = refundedPayload.safeParse(event.data.payload);
      if (
        event.data.type !== 'payment.refunded' ||
        !proof.success ||
        !hasPaymentReference(proof.data) ||
        proof.data.orderId !== id ||
        proof.data.amount !== order.totalPln ||
        proof.data.currency !== order.currency
      )
        throw invalid('Zwrot wymaga potwierdzenia payment.refunded');
    } else if (to === 'PAID' || to === 'CONFIRMED') {
      const proof = succeededPayload.safeParse(event.data.payload);
      if (
        event.data.type !== 'payment.succeeded' ||
        !proof.success ||
        !hasPaymentReference(proof.data) ||
        proof.data.orderId !== id ||
        proof.data.amount !== order.totalPln ||
        proof.data.currency !== order.currency
      )
        throw invalid('Potwierdzenie płatności nie pasuje do zamówienia');
      if (to === 'CONFIRMED' && order.startDate.getTime() <= now.getTime())
        throw invalid('Opłacone zamówienie wymaga ręcznej weryfikacji terminu');
    } else throw invalid('Zdarzenie płatności nie steruje przygotowaniem ani dostawą');
  } else {
    if (cause.eventId && !z.string().uuid().safeParse(cause.eventId).success)
      throw new ValidationError('Nieprawidłowe zdarzenie dostawy');
    sourceEventId = cause.eventId;
    if (to !== 'DELIVERED') throw invalid('Potwierdzenia dostaw nie zmieniają tego statusu');
    const dates = await tx.orderItem.findMany({
      where: { orderId: id },
      distinct: ['deliveryDate'],
      select: { deliveryDate: true },
    });
    const receipts = await tx.completedDelivery.findMany({ where: { orderId: id } });
    const expected = new Set(dates.map(({ deliveryDate }) => deliveryDate.getTime()));
    if (
      expected.size !== 7 ||
      receipts.length !== expected.size ||
      receipts.some((receipt) => !expected.has(receipt.deliveryDate.getTime()))
    )
      throw invalid('Nie potwierdzono wszystkich różnych dni dostawy');
  }
  const changed = await tx.order.updateMany({
    where: { id, status: order.status },
    data: { status: to },
  });
  if (!changed.count) throw invalid('Inne żądanie zmieniło już status zamówienia');
  const previousHistory = await tx.orderStatusHistory.findFirst({
    where: { orderId: id },
    orderBy: { sequence: 'desc' },
  });
  const previousEvent = await tx.outboxEvent.findFirst({
    where: { aggregateId: id },
    orderBy: { sequence: 'desc' },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: id,
      from: order.status,
      to,
      reason: normalizedReason,
      sequence: (previousHistory?.sequence ?? 0) + 1,
      actorId,
      sourceEventId,
    },
  });
  const eventId = randomUUID();
  const type =
    to === 'CONFIRMED'
      ? 'order.confirmed'
      : to === 'CANCELLED'
        ? 'order.cancelled'
        : 'order.status.changed';
  const dates =
    to === 'CONFIRMED'
      ? await tx.orderItem.findMany({
          where: { orderId: id },
          distinct: ['deliveryDate'],
          select: { deliveryDate: true },
          orderBy: { deliveryDate: 'asc' },
        })
      : [];
  const payload = {
    orderId: id,
    userId: order.userId,
    from: order.status,
    to,
    reason: normalizedReason,
    ...(actorId ? { actorId } : {}),
    ...(sourceEventId ? { sourceEventId } : {}),
    ...(cause.kind === 'cancellation' && cause.refundPaymentId
      ? { refundPaymentId: cause.refundPaymentId }
      : {}),
    ...(to === 'CONFIRMED'
      ? { deliveryDates: dates.map(({ deliveryDate }) => deliveryDate.toISOString().slice(0, 10)) }
      : {}),
  };
  const envelope = eventEnvelopeSchema.parse({
    eventId,
    type,
    version: 1,
    occurredAt: now.toISOString(),
    correlationId,
    producer: 'orders-service',
    payload,
  });
  await tx.outboxEvent.create({
    data: {
      id: eventId,
      type,
      aggregateId: id,
      sequence: Math.max(previousEvent?.sequence ?? 0, previousHistory?.sequence ?? 0) + 1,
      payload: { ...envelope, payload },
    },
  });
  return { ...order, status: to };
}

export function transition(
  db: PrismaClient,
  id: string,
  to: OrderStatus,
  reason: string,
  cause: TransitionCause,
  correlationId: string,
) {
  return db.$transaction(async (tx) => {
    await lockOrder(tx, id);
    return transitionInTransaction(tx, id, to, reason, cause, correlationId);
  });
}
