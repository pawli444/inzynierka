import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { EventBus } from './event-bus.ts';
import { logger as defaultLogger } from './logger.ts';

export interface OutboxDatabase {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}
type StoredEvent = {
  id: string;
  type: string;
  payload: unknown;
  aggregateId: string;
  sequence: number;
  attempts: number;
};
export interface OutboxMetrics {
  pending: number;
  published: number;
  dead: number;
}
const lastCleanup = new WeakMap<OutboxDatabase, number>();

export async function outboxMetrics(db: OutboxDatabase): Promise<OutboxMetrics> {
  const [metrics] = await db.$queryRaw<OutboxMetrics[]>`
    SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::integer AS pending,
      COUNT(*) FILTER (WHERE status = 'PUBLISHED')::integer AS published,
      COUNT(*) FILTER (WHERE status = 'DEAD')::integer AS dead FROM "OutboxEvent"`;
  return metrics;
}

export function cleanupPublishedOutbox(db: OutboxDatabase, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 30 * 86400000);
  return db.$executeRaw`DELETE FROM "OutboxEvent" WHERE status = 'PUBLISHED' AND "publishedAt" < ${cutoff}`;
}

/** PostgreSQL remains authoritative. At-least-once: XADD or its acknowledgement may repeat. */
export async function publishOutbox(
  db: OutboxDatabase,
  redis: Redis,
  {
    logger = defaultLogger,
    now = () => new Date(),
    paused = process.env.OUTBOX_PAUSED === 'true',
  }: { logger?: Pick<Logger, 'error'>; now?: () => Date; paused?: boolean } = {},
) {
  if (paused) return { sent: 0, ...(await outboxMetrics(db)) };
  const time = now();
  if (!lastCleanup.has(db) || time.getTime() - lastCleanup.get(db)! >= 3600000) {
    await cleanupPublishedOutbox(db, time);
    lastCleanup.set(db, time.getTime());
  }
  const bus = new EventBus({ publisher: redis });
  let processed = 0;
  let sent = 0;
  while (processed < 50) {
    const remaining = 50 - processed;
    // One ready head per aggregate; blocked heads cannot starve other aggregates.
    const events = await db.$queryRaw<StoredEvent[]>`
      SELECT candidate.* FROM "OutboxEvent" candidate
      WHERE candidate.status = 'PENDING'
        AND (candidate."nextAttemptAt" IS NULL OR candidate."nextAttemptAt" <= ${time})
        AND NOT EXISTS (
          SELECT 1 FROM "OutboxEvent" previous
          WHERE previous."aggregateId" = candidate."aggregateId"
            AND previous.sequence < candidate.sequence AND previous.status <> 'PUBLISHED'
        ) ORDER BY candidate."createdAt", candidate.sequence, candidate.id LIMIT ${remaining}`;
    if (!events.length) break;
    for (const event of events) {
      processed++;
      try {
        const envelope = eventEnvelopeSchema.parse(event.payload);
        if (envelope.eventId !== event.id || envelope.type !== event.type)
          throw new Error('Inconsistent stored envelope');
        await bus.publishStored(envelope);
        await db.$executeRaw`
          UPDATE "OutboxEvent" SET status = 'PUBLISHED', "publishedAt" = COALESCE("publishedAt", ${now()}),
            attempts = attempts + 1, "lastError" = NULL, "nextAttemptAt" = NULL
          WHERE id = ${event.id} AND status <> 'PUBLISHED'`;
        sent++;
      } catch {
        const terminal = event.attempts + 1 >= 5;
        const status = terminal ? 'DEAD' : 'PENDING';
        const retryAt = terminal
          ? null
          : new Date(now().getTime() + Math.min(60000, 1000 * 2 ** Math.min(event.attempts, 6)));
        const changed = await db.$executeRaw`
          UPDATE "OutboxEvent" SET attempts = attempts + 1, status = ${status},
            "lastError" = 'Stream publication failed', "nextAttemptAt" = ${retryAt}
          WHERE id = ${event.id} AND status = 'PENDING' AND attempts = ${event.attempts}`;
        if (changed && terminal)
          logger.error(
            { eventId: event.id, type: event.type, aggregateId: event.aggregateId },
            'Outbox event exhausted five attempts',
          );
      }
    }
  }
  return { sent, ...(await outboxMetrics(db)) };
}
