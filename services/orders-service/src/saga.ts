import { z } from 'zod';
import {
  eventEnvelopeSchema,
  MAX_ORDER_TOTAL_PLN,
  MIN_PAYABLE_TOTAL_PLN,
} from '@nutriplan/contracts';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { lockOrder, transitionInTransaction } from './states.ts';
import { activateWeeklySubscription } from './subscriptions.ts';

export const sagaEventTypes = [
  'payment.succeeded',
  'payment.failed',
  'payment.expired',
  'payment.refunded',
  'delivery.completed',
] as const;
const paymentPayload = z.object({
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  userId: z.string().uuid(),
  sessionId: z.string().startsWith('cs_test_').nullable(),
  paymentIntentId: z
    .string()
    .regex(/^pi_[A-Za-z0-9_]+$/)
    .optional(),
  amount: z.number().int().positive(),
  currency: z.literal('PLN'),
  paidAt: z.string().datetime().optional(),
  expiredAt: z.string().datetime().optional(),
});
const paymentSnapshot = z.object({
  data: z.object({
    id: z.string().uuid(),
    orderId: z.string().uuid(),
    userId: z.string().uuid(),
    stripeSessionId: z.string().nullable(),
    renewalPaymentIntentId: z
      .string()
      .regex(/^pi_[A-Za-z0-9_]+$/)
      .optional(),
    verifiedMandate: z
      .object({
        termsVersion: z.literal('weekly-v1'),
        maxTotalPln: z.int().min(MIN_PAYABLE_TOTAL_PLN).max(MAX_ORDER_TOTAL_PLN),
      })
      .optional(),
    amountPln: z.number().int().positive(),
    currency: z.literal('PLN'),
    status: z.enum(['CREATED', 'PROCESSING', 'SUCCEEDED', 'EXPIRED', 'FAILED', 'REFUNDED']),
  }),
});
const deliveryPayload = z.object({
  orderId: z.string().uuid(),
  deliveryId: z.string().uuid(),
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  deliveredAt: z.string().datetime(),
});

/** Effect, history, outbox and receipt commit together; Redis ACK is outside this function. */
export async function applySagaEvent(
  db: PrismaClient,
  config: OrdersConfig,
  raw: unknown,
  { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {},
) {
  const event = eventEnvelopeSchema.parse(raw);
  if (event.version !== 1 || !sagaEventTypes.some((type) => type === event.type))
    throw new ValidationError('Unsupported saga event');
  const delivery = event.type === 'delivery.completed';
  if (event.producer !== (delivery ? 'delivery-service' : 'payments-service'))
    throw new ValidationError('Invalid event producer');
  const payload = delivery
    ? deliveryPayload.parse(event.payload)
    : paymentPayload.parse(event.payload);
  if (await db.processedEvent.findUnique({ where: { eventId: event.eventId } })) return;
  let verified: z.infer<typeof paymentSnapshot>['data'] | undefined;
  if (!delivery) {
    const proof = paymentPayload.parse(payload);
    if (
      (event.type !== 'payment.failed' && !proof.sessionId && !proof.paymentIntentId) ||
      (proof.sessionId && proof.paymentIntentId) ||
      (event.type === 'payment.succeeded' && !proof.paidAt) ||
      (event.type === 'payment.expired' && !proof.expiredAt)
    )
      throw new ValidationError('Incomplete payment proof');
    try {
      const response = await fetchImpl(
        new URL(
          `/internal/payments/${proof.orderId}`,
          config.paymentsUrl ?? 'http://localhost:3005',
        ),
        {
          headers: {
            'X-Service-Token': config.serviceToken,
            'X-Correlation-Id': event.correlationId,
          },
          signal: AbortSignal.timeout(4000),
        },
      );
      if (!response.ok) throw new Error();
      verified = paymentSnapshot.parse(await response.json()).data;
    } catch {
      throw new ServiceUnavailableError('Nie można uzgodnić płatności');
    }
    if (
      verified.id !== proof.paymentId ||
      verified.orderId !== proof.orderId ||
      verified.userId !== proof.userId ||
      verified.amountPln !== proof.amount ||
      verified.currency !== proof.currency ||
      verified.renewalPaymentIntentId !== proof.paymentIntentId ||
      (proof.sessionId !== null && verified.stripeSessionId !== proof.sessionId)
    )
      throw new ValidationError('Payment proof mismatch');
    if (event.type === 'payment.succeeded' && !['SUCCEEDED', 'REFUNDED'].includes(verified.status))
      throw new ValidationError('Payment is not confirmed');
    if (event.type === 'payment.refunded' && verified.status !== 'REFUNDED')
      throw new ServiceUnavailableError('Pełny zwrot nie został potwierdzony');
    if (
      event.type === 'payment.expired' &&
      !['EXPIRED', 'SUCCEEDED', 'REFUNDED'].includes(verified.status)
    )
      throw new ServiceUnavailableError('Wygaśnięcie sesji nie zostało potwierdzone');
  }
  await db.$transaction(async (tx) => {
    await lockOrder(tx, payload.orderId);
    if (await tx.processedEvent.findUnique({ where: { eventId: event.eventId } })) return;
    let order = await tx.order.findUnique({ where: { id: payload.orderId } });
    if (!order) throw new NotFoundError('Zamówienie nie istnieje');
    if (delivery) {
      const receipt = deliveryPayload.parse(payload);
      if (!['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status))
        throw new ValidationError('Order is not out for delivery');
      const date = new Date(`${receipt.deliveryDate}T00:00:00.000Z`);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== receipt.deliveryDate
      )
        throw new ValidationError('Invalid delivery date');
      const expected = await tx.orderItem.findFirst({
        where: { orderId: order.id, deliveryDate: date },
      });
      if (
        !expected ||
        date > now ||
        Date.parse(receipt.deliveredAt) > now.getTime() + 5000 ||
        Date.parse(receipt.deliveredAt) < date.getTime()
      )
        throw new ValidationError('Invalid delivery date');
      const existingId = await tx.completedDelivery.findUnique({
        where: { deliveryId: receipt.deliveryId },
      });
      if (
        existingId &&
        (existingId.orderId !== order.id || existingId.deliveryDate.getTime() !== date.getTime())
      )
        throw new ValidationError('Delivery ID already belongs to another day/order');
      const existingDay = await tx.completedDelivery.findUnique({
        where: { orderId_deliveryDate: { orderId: order.id, deliveryDate: date } },
      });
      if (!existingId && !existingDay)
        await tx.completedDelivery.create({
          data: {
            deliveryId: receipt.deliveryId,
            orderId: order.id,
            deliveryDate: date,
            deliveredAt: new Date(receipt.deliveredAt),
          },
        });
      if (
        order.status === 'OUT_FOR_DELIVERY' &&
        (await tx.completedDelivery.count({ where: { orderId: order.id } })) === 7
      )
        await transitionInTransaction(
          tx,
          order.id,
          'DELIVERED',
          'Potwierdzono wszystkie siedem dni dostawy',
          { kind: 'deliveries', eventId: event.eventId },
          event.correlationId,
          now,
        );
    } else {
      const proof = paymentPayload.parse(payload);
      if (
        order.userId !== proof.userId ||
        order.totalPln !== proof.amount ||
        Boolean(order.renewalSubscriptionId) !== Boolean(proof.paymentIntentId) ||
        order.currency !== proof.currency
      )
        throw new ValidationError('Payment does not match order');
      if (event.type === 'payment.refunded' && order.status !== 'REFUNDED') {
        await transitionInTransaction(
          tx,
          order.id,
          'REFUNDED',
          'Potwierdzono pełny zwrot płatności',
          { kind: 'payment', event },
          event.correlationId,
          now,
        );
      } else if (event.type === 'payment.succeeded' && verified!.status === 'SUCCEEDED') {
        const cancellation = await tx.orderCancellation.findUnique({
          where: { orderId: order.id },
        });
        if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
          if (!cancellation) throw new ValidationError('Paid closed order requires manual review');
          await tx.processedEvent.create({ data: { eventId: event.eventId } });
          return;
        }
        if (order.status === 'PENDING_PAYMENT')
          order = await transitionInTransaction(
            tx,
            order.id,
            'PAID',
            order.startDate <= now
              ? 'Płatność potwierdzona; termin realizacji minął, wymagana ręczna weryfikacja'
              : 'Płatność potwierdzona',
            { kind: 'payment', event },
            event.correlationId,
            now,
          );
        if (order.status === 'PAID' && order.startDate > now && !cancellation)
          order = await transitionInTransaction(
            tx,
            order.id,
            'CONFIRMED',
            'Potwierdzono płatność i termin realizacji',
            { kind: 'payment', event },
            event.correlationId,
            now,
          );
        if (
          config.subscriptionBillingEnabled &&
          verified!.verifiedMandate &&
          !cancellation &&
          order.status === 'CONFIRMED'
        )
          await activateWeeklySubscription(tx, order, verified!.id, verified!.verifiedMandate, now);
      } else if (
        event.type === 'payment.expired' &&
        verified!.status === 'EXPIRED' &&
        order.status === 'PENDING_PAYMENT' &&
        !(await tx.orderCancellation.findUnique({ where: { orderId: order.id } }))
      ) {
        await transitionInTransaction(
          tx,
          order.id,
          'CANCELLED',
          'Stripe potwierdził wygaśnięcie nieopłaconej sesji',
          { kind: 'payment', event },
          event.correlationId,
          now,
        );
      }
      // failed is only an attempt; expired never rolls back a paid order.
    }
    await tx.processedEvent.create({ data: { eventId: event.eventId } });
  });
}
