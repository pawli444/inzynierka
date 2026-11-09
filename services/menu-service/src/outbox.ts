import type Redis from 'ioredis';
import type { PrismaClient } from './generated/prisma/client.ts';

export async function publishMenuEvents(db: PrismaClient, redis: Redis): Promise<void> {
  const candidates = await db.$queryRaw<Array<{ id: string }>>`
    SELECT candidate."id"
    FROM "OutboxEvent" candidate
    WHERE candidate."status" = 'PENDING'
      AND (candidate."nextAttemptAt" IS NULL OR candidate."nextAttemptAt" <= CURRENT_TIMESTAMP)
      AND NOT EXISTS (
        SELECT 1 FROM "OutboxEvent" previous
        WHERE previous."aggregateId" = candidate."aggregateId"
          AND previous."sequence" < candidate."sequence"
          AND previous."status" <> 'PUBLISHED'
      )
    ORDER BY candidate."createdAt", candidate."sequence"
    LIMIT 50
  `;
  const pending = await db.outboxEvent.findMany({
    where: { id: { in: candidates.map(({ id }) => id) } },
    orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }],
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
          nextAttemptAt: null,
          lastError: null,
        },
      });
    } catch {
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts: { increment: 1 },
          nextAttemptAt: new Date(
            Date.now() + Math.min(60_000, 1_000 * 2 ** Math.min(event.attempts, 6)),
          ),
          lastError: 'Stream publication failed',
        },
      });
    }
  }
}
