import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { orderStatuses, type OrderStatus } from '@nutriplan/contracts';
import { transitionInTransaction, type TransitionCause } from '../src/states.ts';
import type { Prisma } from '../src/generated/prisma/client.ts';

const now = new Date('2030-01-01T00:00:00Z');
const legal = new Set([
  'PENDING_PAYMENT:PAID',
  'PENDING_PAYMENT:CANCELLED',
  'PAID:CONFIRMED',
  'CONFIRMED:IN_PREPARATION',
  'IN_PREPARATION:OUT_FOR_DELIVERY',
  'OUT_FOR_DELIVERY:DELIVERED',
]);
function fixture(status: OrderStatus) {
  const order = {
    id: randomUUID(),
    userId: randomUUID(),
    status,
    totalPln: 35000,
    currency: 'PLN',
    startDate: new Date('2030-01-07'),
  };
  const dates = Array.from({ length: 7 }, (_, i) => ({
    deliveryDate: new Date(Date.UTC(2030, 0, 7 + i)),
  }));
  const tx = {
    order: {
      findUnique: jest.fn(async () => order),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    orderItem: { findMany: jest.fn(async () => dates) },
    orderCancellation: {
      findUnique: jest.fn<() => Promise<{ actorId: string; completedAt: Date | null } | null>>(
        async () => null,
      ),
    },
    completedDelivery: { findMany: jest.fn(async () => dates) },
    orderStatusHistory: {
      findFirst: jest.fn(async () => ({ sequence: 4 })),
      create: jest.fn(async () => ({})),
    },
    outboxEvent: {
      findFirst: jest.fn(async () => ({ sequence: 6 })),
      create: jest.fn(async () => ({})),
    },
  };
  function cause(to: OrderStatus): TransitionCause {
    if (['PAID', 'CONFIRMED', 'CANCELLED'].includes(to))
      return {
        kind: 'payment',
        event: {
          eventId: randomUUID(),
          type: to === 'CANCELLED' ? 'payment.expired' : 'payment.succeeded',
          version: 1,
          producer: 'payments-service',
          correlationId: randomUUID(),
          occurredAt: now.toISOString(),
          payload: {
            orderId: order.id,
            paymentId: randomUUID(),
            sessionId: 'cs_test_state',
            amount: 35000,
            currency: 'PLN',
            paidAt: now.toISOString(),
            expiredAt: now.toISOString(),
          },
        },
      };
    if (to === 'DELIVERED') return { kind: 'deliveries', eventId: randomUUID() };
    return { kind: 'admin', actorId: randomUUID(), expectedStatus: status };
  }
  const move = (to: OrderStatus, proof = cause(to), reason = '  Domain transition  ') =>
    transitionInTransaction(
      tx as unknown as Prisma.TransactionClient,
      order.id,
      to,
      reason,
      proof,
      randomUUID(),
      now,
    );
  return { tx, order, dates, move, cause };
}

it.each(
  orderStatuses.flatMap((from) =>
    orderStatuses.map((to) => ({ from, to, allowed: legal.has(`${from}:${to}`) })),
  ),
)('$from → $to (allowed=$allowed)', async ({ from, to, allowed }) => {
  const { tx, move, order } = fixture(from);
  if (!allowed) {
    await expect(move(to)).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      statusCode: 409,
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
    return;
  }
  await move(to);
  expect(tx.order.updateMany).toHaveBeenCalledWith({
    where: { id: order.id, status: from },
    data: { status: to },
  });
  expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ from, to, sequence: 5, reason: 'Domain transition' }),
  });
  expect(tx.outboxEvent.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      aggregateId: order.id,
      sequence: 7,
      type:
        to === 'CONFIRMED'
          ? 'order.confirmed'
          : to === 'CANCELLED'
            ? 'order.cancelled'
            : 'order.status.changed',
    }),
  });
});
it('rejects stale administrator state and missing delivery receipts before any write', async () => {
  const admin = fixture('CONFIRMED');
  await expect(
    admin.move('IN_PREPARATION', { kind: 'admin', actorId: randomUUID(), expectedStatus: 'PAID' }),
  ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  expect(admin.tx.order.updateMany).not.toHaveBeenCalled();
  const delivery = fixture('OUT_FOR_DELIVERY');
  delivery.tx.completedDelivery.findMany.mockResolvedValue(delivery.dates.slice(0, 6));
  await expect(delivery.move('DELIVERED')).rejects.toMatchObject({
    code: 'INVALID_STATE_TRANSITION',
  });
  expect(delivery.tx.order.updateMany).not.toHaveBeenCalled();
});

it('requires the recorded cancellation and blocks preparation while cancellation is pending', async () => {
  const { tx, move, order } = fixture('CONFIRMED');
  const actorId = randomUUID();
  const refundPaymentId = randomUUID();
  const cause = { kind: 'cancellation' as const, actorId, refundPaymentId };
  await expect(move('CANCELLED', cause)).rejects.toMatchObject({ statusCode: 409 });
  tx.orderCancellation.findUnique.mockResolvedValue({ actorId, completedAt: null });
  await expect(move('IN_PREPARATION')).rejects.toMatchObject({ statusCode: 409 });
  await move('CANCELLED', cause);
  expect(tx.outboxEvent.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      type: 'order.cancelled',
      payload: expect.objectContaining({
        payload: expect.objectContaining({ orderId: order.id, refundPaymentId, actorId }),
      }),
    }),
  });
});
