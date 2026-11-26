import { z } from 'zod';
import type Redis from 'ioredis';
import { ConflictError, consumeStoredEvent, ValidationError } from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import type { PaymentsConfig } from './config.ts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { PaymentProvider } from './stripe.ts';
import { loadCancellationOrder } from './close-checkout.ts';
import { issueRefund, lockPayment } from './refunds.ts';

export const compensationStream = 'events:order.cancelled';
export const compensationGroup = 'payments-compensation-v1';

const payloadSchema = z.object({
  orderId: z.uuid(),
  userId: z.uuid(),
  to: z.literal('CANCELLED'),
  refundPaymentId: z.uuid().optional(),
  actorId: z.uuid().optional(),
});

export function createCompensationConsumer(
  db: PrismaClient,
  redis: Redis,
  config: PaymentsConfig,
  consumer: string,
  fetchImpl = fetch,
) {
  let ready = false;
  return async () => {
    if (process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
    if (!ready) {
      try {
        await redis.xgroup('CREATE', compensationStream, compensationGroup, '0', 'MKSTREAM');
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      }
      ready = true;
    }
    const consume = async (entries: [string, string[]][]) => {
      for (const [streamId, fields] of entries)
        await consumeStoredEvent({
          db,
          redis,
          stream: compensationStream,
          group: compensationGroup,
          streamId,
          fields,
          handler: async (raw) => {
            const event = eventEnvelopeSchema.parse(JSON.parse(raw));
            if (event.type !== 'order.cancelled' || event.producer !== 'orders-service')
              throw new ValidationError('Nieprawidłowe zdarzenie anulowania');
            const payload = payloadSchema.parse(event.payload);
            const order = payload.refundPaymentId
              ? await loadCancellationOrder(config, payload.orderId, event.correlationId, fetchImpl)
              : null;
            await db.$transaction(async (tx) => {
              await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${event.eventId}, 0))::text`;
              if (await tx.processedEvent.findUnique({ where: { eventId: event.eventId } })) return;
              if (payload.refundPaymentId) {
                const payment = await lockPayment(tx, payload.refundPaymentId);
                const closure = await tx.checkoutClosure.findUnique({
                  where: { orderId: payload.orderId },
                });
                if (
                  !payload.actorId ||
                  !order ||
                  order.cancellation?.actorId !== payload.actorId ||
                  !['CANCELLED', 'REFUNDED'].includes(order.status) ||
                  !closure ||
                  order.userId !== payload.userId ||
                  payment.userId !== payload.userId ||
                  payment.orderId !== payload.orderId ||
                  payment.amountPln !== order.totalPln ||
                  payment.currency !== order.currency ||
                  !['SUCCEEDED', 'REFUNDED'].includes(payment.status)
                )
                  throw new ConflictError('Anulowanie nie potwierdza zwrotu tej płatności');
                if (!closure.compensationKey)
                  await tx.checkoutClosure.update({
                    where: { orderId: payload.orderId },
                    data: {
                      compensationKey: event.eventId,
                      compensationActorId: payload.actorId,
                      compensationNextAt: new Date(),
                    },
                  });
              }
              await tx.processedEvent.create({ data: { eventId: event.eventId } });
            });
          },
        });
    };
    const claimed = (await redis.xautoclaim(
      compensationStream,
      compensationGroup,
      consumer,
      60000,
      '0-0',
      'COUNT',
      25,
    )) as [string, [string, string[]][], string[]];
    await consume(claimed[1]);
    for (const position of ['0', '>']) {
      const result = (await redis.xreadgroup(
        'GROUP',
        compensationGroup,
        consumer,
        'COUNT',
        25,
        'STREAMS',
        compensationStream,
        position,
      )) as [string, [string, string[]][]][] | null;
      for (const [, entries] of result ?? []) await consume(entries);
    }
  };
}

export async function processCompensations(
  db: PrismaClient,
  stripe: PaymentProvider,
  onReview: (orderId: string) => void = () => {},
  now = new Date(),
) {
  if (process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
  const jobs = await db.checkoutClosure.findMany({
    where: { compensatedAt: null, compensationNextAt: { lte: now } },
    orderBy: [{ compensationNextAt: 'asc' }, { orderId: 'asc' }],
    take: 4,
  });
  await Promise.all(
    jobs.map(async (job) => {
      if (!job.compensationKey || !job.compensationActorId) return;
      const claimed = await db.checkoutClosure.updateMany({
        where: {
          orderId: job.orderId,
          compensatedAt: null,
          compensationNextAt: job.compensationNextAt,
        },
        data: { compensationNextAt: new Date(now.getTime() + 30000) },
      });
      if (!claimed.count) return;
      try {
        const payment = await db.payment.findUniqueOrThrow({ where: { orderId: job.orderId } });
        if (payment.status !== 'REFUNDED') {
          const refund = await issueRefund({
            db,
            stripe,
            paymentId: payment.id,
            requestKey: job.compensationKey,
            actorId: job.compensationActorId,
            correlationId: job.compensationKey,
            compensation: true,
          });
          if (refund.data.status === 'FAILED' || refund.data.status === 'CANCELED') {
            await db.checkoutClosure.update({
              where: { orderId: job.orderId },
              data: { compensationNextAt: null },
            });
            onReview(job.orderId);
          }
          if (refund.data.status !== 'SUCCEEDED') return;
        }
        await db.checkoutClosure.update({
          where: { orderId: job.orderId },
          data: { compensatedAt: now, compensationNextAt: null },
        });
      } catch {
        onReview(job.orderId);
      }
    }),
  );
}
