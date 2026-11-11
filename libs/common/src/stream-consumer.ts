import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import type { OutboxDatabase } from './outbox.ts';
import { ValidationError, ConflictError } from './errors.ts';
import { logger } from './logger.ts';

export const consumerFailureSchemaSql = `CREATE TABLE IF NOT EXISTS "ConsumerFailure" (
  "key" TEXT PRIMARY KEY, "eventId" TEXT, "stream" TEXT NOT NULL,
  "consumerGroup" TEXT NOT NULL, "streamId" TEXT NOT NULL, "fields" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0, "status" TEXT NOT NULL DEFAULT 'PENDING',
  "nextAttemptAt" TIMESTAMP(3), "lastError" TEXT NOT NULL,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;
interface Failure {
  key: string;
  eventId: string | null;
  stream: string;
  consumerGroup: string;
  streamId: string;
  fields: string;
  attempts: number;
  status: string;
  nextAttemptAt: Date | null;
  firstSeenAt: Date;
}
const lastCleanup = new WeakMap<OutboxDatabase, number>();
export function cleanupProcessedEvents(db: OutboxDatabase, now = new Date()) {
  const cutoff = new Date(now.getTime() - 31 * 86400000);
  return db.$executeRaw`DELETE FROM "ProcessedEvent" WHERE "processedAt" < ${cutoff}`;
}
function envelope(fields: string[]) {
  const offset = fields.indexOf('event');
  try {
    return eventEnvelopeSchema.safeParse(offset < 0 ? undefined : JSON.parse(fields[offset + 1]));
  } catch {
    return eventEnvelopeSchema.safeParse(undefined);
  }
}

/** The handler MUST commit its effect and ProcessedEvent together, before returning. */
export async function consumeStoredEvent({
  db,
  redis,
  stream,
  group,
  streamId,
  fields,
  handler,
  now = new Date(),
}: {
  db: OutboxDatabase;
  redis: Redis;
  stream: string;
  group: string;
  streamId: string;
  fields: string[];
  handler: (raw: string) => Promise<void>;
  now?: Date;
}): Promise<'ACKED' | 'DEFERRED' | 'DEAD'> {
  if (!lastCleanup.has(db) || now.getTime() - lastCleanup.get(db)! >= 3600000) {
    await cleanupProcessedEvents(db, now);
    lastCleanup.set(db, now.getTime());
  }
  const parsed = envelope(fields);
  const eventId = parsed.success ? parsed.data.eventId : null;
  const identity = eventId ?? createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  const key = `${group}:${stream}:${identity}`;
  if (eventId) {
    const processed = await db.$queryRaw<
      { eventId: string }[]
    >`SELECT "eventId" FROM "ProcessedEvent" WHERE "eventId" = ${eventId}`;
    if (processed.length) {
      await redis.xack(stream, group, streamId);
      return 'ACKED';
    }
  }
  const [previous] = await db.$queryRaw<
    Failure[]
  >`SELECT * FROM "ConsumerFailure" WHERE key = ${key}`;
  if (previous?.status === 'DEAD') {
    await redis.xack(stream, group, streamId);
    return 'DEAD';
  }
  if (previous?.status === 'RETRYING' || (previous?.nextAttemptAt && previous.nextAttemptAt > now))
    return 'DEFERRED';
  const cutoff = now.getTime() - 31 * 86400000;
  const streamTime = Number(streamId.split('-')[0]);
  const stale =
    (parsed.success && Date.parse(parsed.data.occurredAt) < cutoff) ||
    (streamTime > 0 && streamTime < cutoff) ||
    (previous && previous.firstSeenAt.getTime() < cutoff);
  let failureCode = 'HANDLER_FAILED';
  try {
    if (stale) {
      failureCode = 'STALE_EVENT';
      throw new Error('Manual reconciliation required');
    }
    if (!parsed.success || parsed.data.version !== 1) {
      failureCode = 'INVALID_EVENT';
      throw new Error('Invalid event');
    }
    await handler(fields[fields.indexOf('event') + 1]);
  } catch {
    const attempts = (previous?.attempts ?? 0) + 1;
    const status = stale || attempts >= 5 ? 'DEAD' : 'PENDING';
    const retry =
      status === 'DEAD'
        ? null
        : new Date(now.getTime() + Math.min(60000, 1000 * 2 ** Math.min(attempts - 1, 6)));
    const rows = await db.$queryRaw<Failure[]>`
      INSERT INTO "ConsumerFailure" (key, "eventId", stream, "consumerGroup", "streamId", fields, attempts, status, "nextAttemptAt", "lastError", "firstSeenAt", "updatedAt")
      VALUES (${key}, ${eventId}, ${stream}, ${group}, ${streamId}, ${JSON.stringify(fields)}, ${attempts}, ${status}, ${retry}, ${failureCode}, ${now}, ${now})
      ON CONFLICT (key) DO UPDATE SET attempts = EXCLUDED.attempts, status = EXCLUDED.status,
        "streamId" = EXCLUDED."streamId", "nextAttemptAt" = EXCLUDED."nextAttemptAt",
        "lastError" = EXCLUDED."lastError", "updatedAt" = EXCLUDED."updatedAt"
      WHERE "ConsumerFailure".status = 'PENDING' AND "ConsumerFailure".attempts = ${previous?.attempts ?? 0}
      RETURNING *`;
    if (rows[0]?.status === 'DEAD') {
      logger.error(
        { eventId, stream, group, streamId, code: failureCode },
        'Consumer message stored in PostgreSQL DLQ',
      );
      await redis.xack(stream, group, streamId);
      return 'DEAD';
    }
    return 'DEFERRED';
  }
  await db.$executeRaw`DELETE FROM "ConsumerFailure" WHERE key = ${key} AND status = 'PENDING'`;
  // Transport failures here leave the entry pending; the committed ProcessedEvent
  // makes the next delivery a no-op. They do not consume the handler's retry budget.
  await redis.xack(stream, group, streamId);
  return 'ACKED';
}

export async function redriveDeadLetter(
  db: OutboxDatabase,
  redis: Redis,
  key: string,
  now = new Date(),
) {
  const [saved] = await db.$queryRaw<Failure[]>`SELECT * FROM "ConsumerFailure" WHERE key = ${key}`;
  if (!saved || !['DEAD', 'RETRYING'].includes(saved.status))
    throw new ConflictError('Wpis nie oczekuje na ręczne ponowienie');
  const fields: string[] = JSON.parse(saved.fields);
  const parsed = envelope(fields);
  if (!parsed.success || Date.parse(parsed.data.occurredAt) < now.getTime() - 31 * 86400000)
    throw new ValidationError('Wpis wymaga naprawy koperty lub ręcznego uzgodnienia stanu');
  const claimed =
    await db.$executeRaw`UPDATE "ConsumerFailure" SET status = 'RETRYING', "updatedAt" = ${now} WHERE key = ${key} AND status = ${saved.status}`;
  if (!claimed) throw new ConflictError('Stan wpisu zmienił się podczas ponowienia');
  try {
    const id = await redis.xadd(saved.stream, '*', ...fields);
    if (!id) throw new Error('Missing Streams acknowledgement');
    await db.$executeRaw`UPDATE "ConsumerFailure" SET status = 'PENDING', attempts = 0, "nextAttemptAt" = NULL, "streamId" = ${id}, "updatedAt" = ${now} WHERE key = ${key} AND status = 'RETRYING'`;
    return id;
  } catch (error) {
    await db.$executeRaw`UPDATE "ConsumerFailure" SET status = 'DEAD', "updatedAt" = ${now} WHERE key = ${key} AND status = 'RETRYING'`;
    throw error;
  }
}

/** Adapter for node-postgres without a shared connection or cross-service database. */
export function createSqlAdapter(
  query: (text: string, values: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>,
): OutboxDatabase {
  const sql = (parts: TemplateStringsArray) =>
    parts.map((part, i) => part + (i < parts.length - 1 ? `$${i + 1}` : '')).join('');
  return {
    async $queryRaw<T>(parts: TemplateStringsArray, ...values: unknown[]) {
      return (await query(sql(parts), values)).rows as T;
    },
    async $executeRaw(parts: TemplateStringsArray, ...values: unknown[]) {
      return (await query(sql(parts), values)).rowCount ?? 0;
    },
  };
}
