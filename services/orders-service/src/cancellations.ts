import { z } from 'zod';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { cancellable, lockOrder, transitionInTransaction } from './states.ts';

export const cancellationBody = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const closureProof = z.object({
  data: z.object({
    orderId: z.uuid(),
    userId: z.uuid(),
    paymentId: z.uuid().nullable(),
    amountPln: z.number().int().positive(),
    currency: z.literal('PLN'),
    status: z.enum(['NO_INTENT', 'EXPIRED', 'PAID', 'REFUNDED']),
  }),
});

export async function requestCancellation(
  db: PrismaClient,
  orderId: string,
  actorId: string,
  reason: string,
  correlationId: string,
) {
  return db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { cancellation: true },
    });
    if (!order) throw new NotFoundError('Zamówienie nie istnieje');
    if (order.status === 'CANCELLED' || order.status === 'REFUNDED')
      return { id: orderId, status: order.status, cancellationStatus: 'COMPLETED' as const };
    if (!cancellable.some((status) => status === order.status))
      throw new ConflictError('Anulowanie jest dostępne przed rozpoczęciem przygotowania');
    if (!order.cancellation)
      await tx.orderCancellation.create({ data: { orderId, actorId, reason, correlationId } });
    return { id: orderId, status: order.status, cancellationStatus: 'PENDING' as const };
  });
}

async function readClosure(
  config: OrdersConfig,
  orderId: string,
  correlationId: string,
  fetchImpl: typeof fetch,
) {
  try {
    const response = await fetchImpl(
      new URL(
        `/internal/payments/${orderId}/close-checkout`,
        config.paymentsUrl ?? 'http://localhost:3005',
      ),
      {
        method: 'POST',
        headers: {
          'X-Service-Token': config.serviceToken,
          'X-Correlation-Id': correlationId,
          'Content-Type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(17000),
      },
    );
    if (!response.ok) throw new Error();
    return closureProof.parse(await response.json()).data;
  } catch {
    throw new ServiceUnavailableError('Nie można potwierdzić zamknięcia Checkout');
  }
}

export async function processCancellations(
  db: PrismaClient,
  config: OrdersConfig,
  fetchImpl = fetch,
  onError: (orderId: string) => void = () => {},
  now = new Date(),
) {
  if (process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
  const pending = await db.orderCancellation.findMany({
    where: { completedAt: null, nextAttemptAt: { lte: now } },
    orderBy: [{ nextAttemptAt: 'asc' }, { orderId: 'asc' }],
    take: 4,
  });
  await Promise.all(
    pending.map(async (request) => {
      const id = request.orderId;
      const claimed = await db.orderCancellation.updateMany({
        where: { orderId: id, completedAt: null, nextAttemptAt: request.nextAttemptAt },
        data: { nextAttemptAt: new Date(now.getTime() + 30000) },
      });
      if (!claimed.count) return;
      try {
        const proof = await readClosure(config, id, request.correlationId, fetchImpl);
        await db.$transaction(async (tx) => {
          await lockOrder(tx, id);
          const order = await tx.order.findUniqueOrThrow({
            where: { id },
            include: { cancellation: true },
          });
          if (order.cancellation?.completedAt) return;
          if (
            proof.orderId !== id ||
            proof.userId !== order.userId ||
            proof.amountPln !== order.totalPln ||
            proof.currency !== order.currency ||
            (proof.status === 'NO_INTENT') !== (proof.paymentId === null) ||
            (['NO_INTENT', 'EXPIRED'].includes(proof.status) &&
              ['PAID', 'CONFIRMED'].includes(order.status))
          )
            throw new ConflictError('Dowód zamknięcia płatności nie zgadza się z zamówieniem');
          if (order.status !== 'CANCELLED' && order.status !== 'REFUNDED')
            await transitionInTransaction(
              tx,
              id,
              proof.status === 'REFUNDED' ? 'REFUNDED' : 'CANCELLED',
              request.reason,
              {
                kind: 'cancellation',
                actorId: request.actorId,
                ...(proof.status === 'PAID' ? { refundPaymentId: proof.paymentId! } : {}),
              },
              request.correlationId,
              now,
            );
          await tx.orderCancellation.update({ where: { orderId: id }, data: { completedAt: now } });
        });
      } catch {
        // The lease delays retry on the next sweep, including after a process restart.
        onError(id);
      }
    }),
  );
}
