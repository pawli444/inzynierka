import type Redis from 'ioredis';
import type { PrismaClient } from './generated/prisma/client.ts';

/** XADD confirmation marks publication, never consumer completion. */
export async function publishOrderEvents(db: PrismaClient, redis: Redis) {
  const events = await db.outboxEvent.findMany({
    where: {
      status: 'PENDING',
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }],
    take: 50,
  });
  for (const event of events) {
    const earlier = await db.outboxEvent.findFirst({
      where: {
        aggregateId: event.aggregateId,
        sequence: { lt: event.sequence },
        status: { not: 'PUBLISHED' },
      },
      select: { id: true },
    });
    if (earlier) continue;
    try {
      await redis.xadd(`events:${event.type}`, '*', 'event', JSON.stringify(event.payload));
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: 'PUBLISHED',
          publishedAt: event.publishedAt ?? new Date(),
          attempts: { increment: 1 },
          nextAttemptAt: null,
          lastError: null,
        },
      });
    } catch {
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts: { increment: 1 },
          lastError: 'Stream publication failed',
          nextAttemptAt: new Date(
            Date.now() + Math.min(60000, 1000 * 2 ** Math.min(event.attempts, 6)),
          ),
        },
      });
    }
  }
}
