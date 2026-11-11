import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { jest } from '@jest/globals';
import pg from 'pg';
import {
  createRedisClient,
  publishOutbox,
  cleanupPublishedOutbox,
  outboxMetrics,
} from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { createOrdersDatabase } from '../src/database.ts';
import { ordersDatabaseUrl } from '../../../scripts/orders-database.ts';

const schema = `outbox_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(ordersDatabaseUrl(process.env, true));
url.searchParams.delete('schema');
const admin = new pg.Pool({ connectionString: url.toString() });
url.searchParams.set('schema', schema);
const db = createOrdersDatabase(url.toString());
const redis = createRedisClient(
  `redis://:${process.env.TEST_REDIS_PASSWORD ?? 'test-only-password'}@127.0.0.1:${process.env.TEST_REDIS_PORT ?? '6380'}/3`,
);
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const connection = await admin.connect();
  try {
    await connection.query(`SET search_path TO "${schema}"`);
    await connection.query(
      await readFile(
        new URL('../prisma/migrations/202611110001_orders/migration.sql', import.meta.url),
        'utf8',
      ),
    );
  } finally {
    connection.release();
  }
});
beforeEach(async () => {
  await db.outboxEvent.deleteMany();
  await redis.flushdb();
});
afterAll(async () => {
  await redis.quit();
  await db.$disconnect();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});
async function event(aggregateId = randomUUID(), sequence = 1) {
  const id = randomUUID();
  return db.outboxEvent.create({
    data: {
      id,
      type: 'order.status.changed',
      aggregateId,
      sequence,
      payload: {
        eventId: id,
        type: 'order.status.changed',
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        producer: 'orders-service',
        payload: { orderId: aggregateId, sequence },
      },
    },
  });
}

it('stops at five failures, logs DEAD without payload and blocks later aggregate events', async () => {
  const first = await event();
  const second = await event(first.aggregateId, 2);
  const logger = { error: jest.fn() };
  const offline = createRedisClient('redis://127.0.0.1:1', {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
  let time = Date.now();
  try {
    for (let attempt = 1; attempt <= 5; attempt++) {
      await publishOutbox(db, offline, { logger, now: () => new Date(time) });
      const saved = await db.outboxEvent.findUniqueOrThrow({ where: { id: first.id } });
      expect(saved.attempts).toBe(attempt);
      expect(saved.status).toBe(attempt === 5 ? 'DEAD' : 'PENDING');
      if (attempt < 5) {
        expect(saved.nextAttemptAt!.getTime() - time).toBe(1000 * 2 ** (attempt - 1));
        await publishOutbox(db, offline, { logger, now: () => new Date(time) });
        expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: first.id } })).attempts).toBe(
          attempt,
        );
        time = saved.nextAttemptAt!.getTime();
      }
    }
  } finally {
    offline.disconnect();
  }
  expect(logger.error).toHaveBeenCalledTimes(1);
  expect(logger.error.mock.calls[0][0]).toEqual({
    eventId: first.id,
    type: first.type,
    aggregateId: first.aggregateId,
  });
  const other = await event();
  await publishOutbox(db, redis);
  expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: second.id } })).attempts).toBe(0);
  expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: other.id } })).status).toBe(
    'PUBLISHED',
  );
  expect(await outboxMetrics(db)).toEqual({ pending: 1, dead: 1, published: 1 });
});

it('resumes automatically after the retry deadline once Redis is available, without resetting database fields', async () => {
  const saved = await event();
  const started = Date.now();
  const offline = createRedisClient('redis://127.0.0.1:1', {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
  try {
    await publishOutbox(db, offline, { now: () => new Date(started) });
  } finally {
    offline.disconnect();
  }
  expect((await publishOutbox(db, redis, { now: () => new Date(started + 999) })).sent).toBe(0);
  expect((await publishOutbox(db, redis, { now: () => new Date(started + 1000) })).sent).toBe(1);
  const restored = await db.outboxEvent.findUniqueOrThrow({ where: { id: saved.id } });
  expect(restored.status).toBe('PUBLISHED');
  expect(restored.payload).toEqual(saved.payload);
  expect(restored.nextAttemptAt).toBeNull();
});

it('drains aggregate sequence in order and preserves saved identity, time and payload', async () => {
  const first = await event();
  const second = await event(first.aggregateId, 2);
  const result = await publishOutbox(db, redis);
  expect(result).toEqual({ sent: 2, pending: 0, dead: 0, published: 2 });
  const entries = await redis.xrange('events:order.status.changed', '-', '+');
  expect(
    entries.map(([, fields]) => eventEnvelopeSchema.parse(JSON.parse(fields[1])).eventId),
  ).toEqual([first.id, second.id]);
  expect(JSON.parse(entries[0][1][1])).toEqual(first.payload);
});

it('keeps replay identity and first publishedAt on duplicate publication', async () => {
  const saved = await event();
  await publishOutbox(db, redis);
  const first = await db.outboxEvent.findUniqueOrThrow({ where: { id: saved.id } });
  await db.outboxEvent.update({ where: { id: saved.id }, data: { status: 'PENDING' } });
  await publishOutbox(db, redis);
  const replay = await db.outboxEvent.findUniqueOrThrow({ where: { id: saved.id } });
  expect(replay.publishedAt).toEqual(first.publishedAt);
  const entries = await redis.xrange('events:order.status.changed', '-', '+');
  expect(entries).toHaveLength(2);
  expect(entries[0][1]).toEqual(entries[1][1]);
});

it('deletes only PUBLISHED events older than thirty days since first publication', async () => {
  const now = new Date();
  const old = new Date(now.getTime() - 31 * 86400000);
  const remove = await event();
  const recent = await event();
  const pending = await event();
  const dead = await event();
  await db.outboxEvent.update({
    where: { id: remove.id },
    data: { status: 'PUBLISHED', publishedAt: old },
  });
  await db.outboxEvent.update({
    where: { id: recent.id },
    data: { status: 'PUBLISHED', publishedAt: now, createdAt: old },
  });
  await db.outboxEvent.update({ where: { id: pending.id }, data: { createdAt: old } });
  await db.outboxEvent.update({
    where: { id: dead.id },
    data: { status: 'DEAD', createdAt: old, publishedAt: old },
  });
  expect(await cleanupPublishedOutbox(db, now)).toBe(1);
  expect(await db.outboxEvent.count()).toBe(3);
  expect(await db.outboxEvent.findUnique({ where: { id: recent.id } })).not.toBeNull();
});

it('pauses publication without losing pending events or performing retention', async () => {
  const saved = await event();
  expect(await publishOutbox(db, redis, { paused: true })).toEqual({
    sent: 0,
    pending: 1,
    published: 0,
    dead: 0,
  });
  expect(await redis.xlen('events:order.status.changed')).toBe(0);
  await publishOutbox(db, redis, { paused: false });
  expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: saved.id } })).status).toBe(
    'PUBLISHED',
  );
});
