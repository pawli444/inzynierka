import type Redis from 'ioredis';
import type { PrismaClient } from './generated/prisma/client.ts';

// A failed acknowledgement may produce a duplicate. Consumers must deduplicate eventId.
export async function publishPendingEvents(db: PrismaClient, redis: Redis): Promise<void> {
  const pending = await db.outboxEvent.findMany({
    where: {
      status: 'PENDING',
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  for (const event of pending) {
    try {
      await redis.xadd(`events:${event.type}`, '*', 'event', JSON.stringify(event.payload));
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: 'PUBLISHED',
          publishedAt: event.publishedAt ?? new Date(),
          attempts: { increment: 1 },
          lastError: null,
        },
      });
    } catch {
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts: { increment: 1 },
          nextAttemptAt: new Date(
            Date.now() + Math.min(60000, 1000 * 2 ** Math.min(event.attempts, 6)),
          ),
          lastError: 'Stream publication failed',
        },
      });
    }
  }
}
