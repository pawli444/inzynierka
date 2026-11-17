import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { jest } from '@jest/globals';
import { createRedisClient } from '../src/redis.ts';
import {
  consumeStoredEvent,
  consumerFailureSchemaSql,
  createSqlAdapter,
  redriveDeadLetter,
  cleanupProcessedEvents,
} from '../src/stream-consumer.ts';
import { replayOutboxes } from '../src/outbox-replay.ts';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { ordersDatabaseUrl } from '../../../scripts/orders-database.ts';
import { processStreamEntry } from '../../../services/notifications-service/src/consumer.ts';
import { migrateNotifications } from '../../../services/notifications-service/src/database.ts';
import { dispatchQueuedNotifications } from '../../../services/notifications-service/src/queue.ts';

const schema = `consumer_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(ordersDatabaseUrl(process.env, true));
url.searchParams.delete('schema');
const admin = new pg.Pool({ connectionString: url.toString() });
const pool = new pg.Pool({ connectionString: url.toString(), options: `-c search_path=${schema}` });
const db = createSqlAdapter((text, values) => pool.query(text, values));
const redis = createRedisClient(
  `redis://:${process.env.TEST_REDIS_PASSWORD ?? 'test-only-password'}@127.0.0.1:${process.env.TEST_REDIS_PORT ?? '6380'}/4`,
);
const stream = 'events:user.password.changed';
const group = 'test-consumer';
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await pool.query(consumerFailureSchemaSql);
  await pool.query(
    'CREATE TABLE "ProcessedEvent" ("eventId" TEXT PRIMARY KEY, "processedAt" TIMESTAMP DEFAULT CURRENT_TIMESTAMP)',
  );
  await migrateNotifications(pool);
  await pool.query('CREATE TABLE "Effect" ("id" TEXT PRIMARY KEY, "count" INTEGER NOT NULL)');
  await pool.query(
    'CREATE TABLE "OutboxEvent" (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload JSONB NOT NULL, "aggregateId" TEXT NOT NULL, sequence INTEGER NOT NULL, status TEXT NOT NULL, "publishedAt" TIMESTAMP, "nextAttemptAt" TIMESTAMP, "lastError" TEXT)',
  );
});
beforeEach(async () => {
  await pool.query('DELETE FROM "Notification"');
  await pool.query('DELETE FROM "ConsumerFailure"');
  await pool.query('DELETE FROM "ProcessedEvent"');
  await pool.query('DELETE FROM "Effect"');
  await pool.query('DELETE FROM "OutboxEvent"');
  await redis.flushdb();
});
afterAll(async () => {
  await redis.quit();
  await pool.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});
const event = (occurredAt = new Date().toISOString()) => ({
  eventId: randomUUID(),
  type: 'user.password.changed',
  version: 1,
  occurredAt,
  correlationId: randomUUID(),
  producer: 'users-service',
  payload: { userId: '00000000-0000-4000-8000-000000000001', email: 'test@example.test' },
});
async function add(raw: unknown, consumerGroup = group) {
  await redis.xgroup('CREATE', stream, consumerGroup, '0-0', 'MKSTREAM').catch((error: Error) => {
    if (!error.message.includes('BUSYGROUP')) throw error;
  });
  const fields = ['event', typeof raw === 'string' ? raw : JSON.stringify(raw)];
  const streamId = (await redis.xadd(stream, '*', ...fields))!;
  await redis.xreadgroup(
    'GROUP',
    consumerGroup,
    'consumer-one',
    'COUNT',
    20,
    'STREAMS',
    stream,
    '>',
  );
  return { stream, group: consumerGroup, streamId, fields };
}
async function effect(raw: string) {
  const envelope = eventEnvelopeSchema.parse(JSON.parse(raw));
  const connection = await pool.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [envelope.eventId]);
    if (
      !(
        await connection.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [
          envelope.eventId,
        ])
      ).rowCount
    ) {
      await connection.query(
        'INSERT INTO "Effect" (id, count) VALUES ($1, 1) ON CONFLICT (id) DO UPDATE SET count = "Effect".count + 1',
        [envelope.eventId],
      );
      await connection.query('INSERT INTO "ProcessedEvent" ("eventId") VALUES ($1)', [
        envelope.eventId,
      ]);
    }
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
const pending = async (consumerGroup = group) =>
  (await redis.xpending(stream, consumerGroup)) as [
    number,
    string | null,
    string | null,
    unknown[],
  ];

it('retains a message published before the consumer started and atomically deduplicates its effects', async () => {
  const saved = event();
  await redis.xadd(stream, '*', 'event', JSON.stringify(saved));
  await redis.xgroup('CREATE', stream, group, '0-0');
  const entries = (await redis.xreadgroup(
    'GROUP',
    group,
    'late-consumer',
    'COUNT',
    20,
    'STREAMS',
    stream,
    '>',
  )) as [string, [string, string[]][]][];
  const [streamId, fields] = entries[0][1][0];
  expect(
    await consumeStoredEvent({ db, redis, stream, group, streamId, fields, handler: effect }),
  ).toBe('ACKED');
  const duplicate = await add(saved);
  await consumeStoredEvent({ db, redis, ...duplicate, handler: effect });
  expect(
    (await pool.query('SELECT count FROM "Effect" WHERE id=$1', [saved.eventId])).rows[0].count,
  ).toBe(1);
  expect((await pending())[0]).toBe(0);
});

it('survives a crash after effect commit but before XACK without reapplying the effect', async () => {
  const saved = event();
  const entry = await add(saved);
  const brokenAck = new Proxy(redis, {
    get(target, property) {
      if (property === 'xack')
        return async () => {
          throw new Error('Crash before acknowledgement');
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  await expect(
    consumeStoredEvent({ db, redis: brokenAck, ...entry, handler: effect }),
  ).rejects.toThrow('Crash');
  expect((await pending())[0]).toBe(1);
  // Advance Redis' pending idle time without sleeping for a minute, then let a
  // different consumer reclaim the actual PEL entry using the production limit.
  await redis.xclaim(stream, group, 'consumer-one', 0, entry.streamId, 'IDLE', 61000);
  const claimed = (await redis.xautoclaim(
    stream,
    group,
    'replacement-consumer',
    60000,
    '0-0',
    'COUNT',
    20,
  )) as [string, [string, string[]][], string[]];
  expect(claimed[1].map(([id]) => id)).toEqual([entry.streamId]);
  const ownership = (await redis.xpending(stream, group, '-', '+', 10)) as [
    string,
    string,
    number,
    number,
  ][];
  expect(ownership[0][1]).toBe('replacement-consumer');
  const repeated = jest.fn(effect);
  await consumeStoredEvent({
    db,
    redis,
    stream,
    group,
    streamId: claimed[1][0][0],
    fields: claimed[1][0][1],
    handler: repeated,
  });
  expect(repeated).not.toHaveBeenCalled();
  expect(
    (await pool.query('SELECT count FROM "Effect" WHERE id=$1', [saved.eventId])).rows[0].count,
  ).toBe(1);
  expect((await pending())[0]).toBe(0);
});

it('persists a poison message in PostgreSQL before ACK after five attempts, then permits a safe redrive', async () => {
  const saved = event();
  const entry = await add(saved);
  let time = Date.now();
  const fail = jest.fn(async () => {
    throw new Error('Dependency failure');
  });
  for (let attempt = 1; attempt <= 5; attempt++) {
    expect(
      await consumeStoredEvent({ db, redis, ...entry, handler: fail, now: new Date(time) }),
    ).toBe(attempt === 5 ? 'DEAD' : 'DEFERRED');
    const row = (await pool.query('SELECT * FROM "ConsumerFailure"')).rows[0];
    expect(row.attempts).toBe(attempt);
    expect((await pending())[0]).toBe(attempt === 5 ? 0 : 1);
    if (attempt < 5) {
      await consumeStoredEvent({ db, redis, ...entry, handler: fail, now: new Date(time) });
      expect(fail).toHaveBeenCalledTimes(attempt);
      time = new Date(row.nextAttemptAt).getTime();
    }
  }
  const dead = (await pool.query('SELECT * FROM "ConsumerFailure"')).rows[0];
  expect(JSON.parse(dead.fields)).toEqual(entry.fields);
  expect(dead.eventId).toBe(saved.eventId);
  const redriveId = await redriveDeadLetter(db, redis, dead.key);
  const delivered = (await redis.xreadgroup(
    'GROUP',
    group,
    'consumer-two',
    'COUNT',
    20,
    'STREAMS',
    stream,
    '>',
  )) as [string, [string, string[]][]][];
  expect(delivered[0][1][0][0]).toBe(redriveId);
  await consumeStoredEvent({
    db,
    redis,
    stream,
    group,
    streamId: redriveId,
    fields: delivered[0][1][0][1],
    handler: effect,
  });
  expect(
    (await pool.query('SELECT count FROM "Effect" WHERE id=$1', [saved.eventId])).rows[0].count,
  ).toBe(1);
  expect((await pending())[0]).toBe(0);
});

it('does not ACK when the durable failure record cannot be written', async () => {
  const entry = await add(event());
  await pool.query(
    'ALTER TABLE "ConsumerFailure" ADD CONSTRAINT reject_failure CHECK (false) NOT VALID',
  );
  try {
    await expect(
      consumeStoredEvent({
        db,
        redis,
        ...entry,
        handler: async () => {
          throw new Error('fail');
        },
      }),
    ).rejects.toThrow();
  } finally {
    await pool.query('ALTER TABLE "ConsumerFailure" DROP CONSTRAINT reject_failure');
  }
  expect((await pending())[0]).toBe(1);
});

it('quarantines messages older than the deduplication window and rejects their blind redrive', async () => {
  const entry = await add(event(new Date(Date.now() - 32 * 86400000).toISOString()));
  const handler = jest.fn(effect);
  expect(await consumeStoredEvent({ db, redis, ...entry, handler })).toBe('DEAD');
  expect(handler).not.toHaveBeenCalled();
  const dead = (await pool.query('SELECT * FROM "ConsumerFailure"')).rows[0];
  expect(dead.lastError).toBe('STALE_EVENT');
  await expect(redriveDeadLetter(db, redis, dead.key)).rejects.toMatchObject({ statusCode: 400 });
});

it('expires deduplication after 31 days while quarantining an old duplicate instead of replaying its effect', async () => {
  const now = new Date();
  const saved = event(new Date(now.getTime() - 32 * 86400000).toISOString());
  await pool.query(
    'INSERT INTO "ProcessedEvent" ("eventId", "processedAt") VALUES ($1, $2), ($3, $4)',
    [
      saved.eventId,
      new Date(now.getTime() - 32 * 86400000),
      randomUUID(),
      new Date(now.getTime() - 86400000),
    ],
  );
  await pool.query('INSERT INTO "Effect" VALUES ($1, 1)', [saved.eventId]);
  expect(await cleanupProcessedEvents(db, now)).toBe(1);
  const handler = jest.fn(effect);
  await consumeStoredEvent({ db, redis, ...(await add(saved)), handler, now });
  expect(handler).not.toHaveBeenCalled();
  expect(
    (await pool.query('SELECT count FROM "Effect" WHERE id=$1', [saved.eventId])).rows[0].count,
  ).toBe(1);
});

async function sourceEvents(status = 'PUBLISHED') {
  const records = [event(), event()];
  const publishedAt = new Date();
  for (const [index, saved] of records.entries())
    await pool.query(
      'INSERT INTO "OutboxEvent" (id, type, payload, "aggregateId", sequence, status, "publishedAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        saved.eventId,
        saved.type,
        JSON.stringify(saved),
        'same-aggregate',
        index + 1,
        status,
        status === 'PUBLISHED' ? publishedAt : null,
      ],
    );
  return { records, publishedAt };
}
const recovery = () => ({
  sources: [{ name: 'users', db }],
  redis,
  publishersPaused: true,
  consumersPaused: true,
  groups: [{ stream, group }],
});
async function drainRecovered() {
  const messages = (await redis.xreadgroup(
    'GROUP',
    group,
    'recovered-consumer',
    'COUNT',
    20,
    'STREAMS',
    stream,
    '>',
  )) as [string, [string, string[]][]][];
  for (const [streamId, fields] of messages[0][1])
    await consumeStoredEvent({ db, redis, stream, group, streamId, fields, handler: effect });
}

it('rebuilds streams and groups from retained PostgreSQL after complete loss of Redis without duplicating prior effects', async () => {
  const { records, publishedAt } = await sourceEvents();
  await consumeStoredEvent({ db, redis, ...(await add(records[0])), handler: effect });
  await add(records[1]);
  // Only this isolated test's Redis database is erased; PostgreSQL is retained.
  await redis.flushdb();
  const result = await replayOutboxes(recovery());
  expect(result.counts).toEqual({ users: 2 });
  expect((await replayOutboxes({ ...recovery(), resume: true })).counts).toEqual({ users: 2 });
  expect(await redis.xlen(stream)).toBe(2);
  const restored = await redis.xrange(stream, '-', '+');
  expect(restored.map(([, fields]) => JSON.parse(fields[1]).eventId)).toEqual(
    records.map((record) => record.eventId),
  );
  await drainRecovered();
  expect(
    (await pool.query('SELECT SUM(count)::integer AS total FROM "Effect"')).rows[0].total,
  ).toBe(2);
  expect(
    (await pool.query('SELECT DISTINCT "publishedAt" FROM "OutboxEvent"')).rows[0].publishedAt,
  ).toEqual(publishedAt);
});

it('resumes a replay interrupted between publications using the same identities and tolerates duplicate transport entries', async () => {
  await sourceEvents('PENDING');
  let calls = 0;
  const broken = new Proxy(redis, {
    get(target, property) {
      if (property === 'xadd')
        return async (...args: string[]) => {
          if (++calls === 2) throw new Error('Replay interrupted');
          return redis.xadd(...args);
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  await expect(replayOutboxes({ ...recovery(), redis: broken })).rejects.toThrow(
    'Replay interrupted',
  );
  expect(await redis.xlen(stream)).toBe(1);
  expect((await replayOutboxes({ ...recovery(), resume: true })).counts.users).toBe(2);
  expect(await redis.xlen(stream)).toBe(3);
  await drainRecovered();
  expect(
    (await pool.query('SELECT SUM(count)::integer AS total FROM "Effect"')).rows[0].total,
  ).toBe(2);
});

it('rejects unpaused workers, inconsistent source envelopes and a broker with live events before replay', async () => {
  await expect(replayOutboxes({ ...recovery(), consumersPaused: false })).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(await redis.dbsize()).toBe(0);
  await sourceEvents();
  await pool.query('UPDATE "OutboxEvent" SET payload=\'{}\'::jsonb');
  await expect(replayOutboxes(recovery())).rejects.toMatchObject({ statusCode: 400 });
  expect(await redis.dbsize()).toBe(0);
  await redis.xadd(stream, '*', 'event', JSON.stringify(event()));
  await expect(replayOutboxes(recovery())).rejects.toMatchObject({ statusCode: 409 });
  expect(await redis.xlen(stream)).toBe(1);
});

it('integrates notifications with the same durable protocol without sending duplicate mail', async () => {
  const saved = event();
  const entry = await add(saved, 'notifications-email');
  const transport = { send: jest.fn(async () => undefined) };
  const overrides = {
    fetchImpl: async () =>
      Response.json({
        data: { id: saved.payload.userId, email: saved.payload.email, firstName: 'Jan' },
      }),
  };
  await processStreamEntry(
    redis,
    pool,
    transport,
    stream,
    entry.streamId,
    entry.fields,
    'test-service-token',
    'http://localhost:5173',
    overrides,
  );
  const duplicate = await add(saved, 'notifications-email');
  await processStreamEntry(
    redis,
    pool,
    transport,
    stream,
    duplicate.streamId,
    duplicate.fields,
    'test-service-token',
    'http://localhost:5173',
    overrides,
  );
  expect(transport.send).not.toHaveBeenCalled();
  expect(
    (await pool.query('SELECT 1 FROM "Notification" WHERE "sourceEventId"=$1', [saved.eventId]))
      .rowCount,
  ).toBe(1);
  expect((await pending('notifications-email'))[0]).toBe(0);
  await dispatchQueuedNotifications(pool, transport, 'test-service-token', redis);
  await dispatchQueuedNotifications(pool, transport, 'test-service-token', redis);
  expect(transport.send).toHaveBeenCalledTimes(1);
  expect((await pending('notifications-email'))[0]).toBe(0);
});
