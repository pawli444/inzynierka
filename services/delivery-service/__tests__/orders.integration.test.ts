import { issueAccessToken } from '@nutriplan/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import request from 'supertest';
import { orderMealSlots } from '@nutriplan/contracts';
import { migrateDelivery } from '../src/database.ts';
import { applyOrderEvent } from '../src/orders.ts';
import { createDeliveryApp } from '../src/app.ts';
import { processDeliveryEntry, deliveryGroup } from '../src/consumer.ts';
const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `delivery_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url }),
  db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380');
const userId = randomUUID(),
  orderId = randomUUID(),
  secret = 'delivery-test-service-secret',
  jwtSecret = 'delivery-test-jwt-secret-at-least-32';
const token = issueAccessToken({ id: userId, role: 'CLIENT' }, jwtSecret);
const now = new Date('2030-01-01T00:00:00Z');
const dates = Array.from({ length: 7 }, (_, day) =>
  new Date(Date.parse('2030-01-15') + day * 86400000).toISOString(),
);
function snapshot() {
  return {
    id: orderId,
    userId,
    status: 'CONFIRMED',
    startDate: dates[0],
    endDate: dates[6],
    addressSnapshot: {
      id: randomUUID(),
      street: 'Testowa 1',
      city: 'Warszawa',
      postalCode: '00-001',
      latitude: 52,
      longitude: 21,
      verificationStatus: 'VERIFIED',
    },
    items: dates.flatMap((deliveryDate) => orderMealSlots.map((slot) => ({ deliveryDate, slot }))),
  };
}
let order = snapshot(),
  dependencyStatus = 200,
  calls = 0;
const config = {
  ordersUrl: 'http://orders.test',
  serviceToken: secret,
  fetchImpl: (async (resource: string | URL | Request, options?: RequestInit) => {
    calls++;
    expect(String(resource)).toBe(`http://orders.test/internal/orders/${orderId}`);
    expect(options?.headers).toEqual({ 'X-Service-Token': secret });
    return Response.json({ data: order }, { status: dependencyStatus });
  }) as typeof fetch,
};
function event(type = 'order.confirmed') {
  return {
    eventId: randomUUID(),
    type,
    version: 1,
    producer: 'orders-service',
    occurredAt: now.toISOString(),
    correlationId: randomUUID(),
    payload: {
      orderId,
      userId,
      ...(type === 'order.confirmed'
        ? { deliveryDates: dates.map((date) => date.slice(0, 10)) }
        : {}),
    },
  };
}
const apply = (envelope = event()) => applyOrderEvent(JSON.stringify(envelope), db, config, now);
const app = createDeliveryApp({ db, jwtSecret, pingRedis: () => redis.ping() });
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await Promise.all([migrateDelivery(db), migrateDelivery(db)]);
});
beforeEach(async () => {
  await db.query(
    'TRUNCATE "Delivery","DeliveryOrder","DeliveryPreference","ProcessedEvent","ConsumerFailure" CASCADE',
  );
  order = snapshot();
  dependencyStatus = 200;
  calls = 0;
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});

it('creates exactly seven immutable, unique deliveries and never trusts supplied coordinates', async () => {
  const envelope = event();
  await Promise.all([apply(envelope), apply(envelope), apply(event())]);
  let rows = (await db.query('SELECT * FROM "Delivery" ORDER BY "deliveryDate"')).rows;
  expect(rows).toHaveLength(7);
  expect(new Set(rows.map((row) => row.deliveryDate.toISOString())).size).toBe(7);
  expect(rows[0]).toMatchObject({
    userId,
    orderId,
    status: 'SCHEDULED',
    geocodingStatus: 'PENDING',
    latitude: null,
    longitude: null,
    timeWindowFrom: '06:00',
    timeWindowTo: '10:00',
    address: { street: 'Testowa 1' },
  });
  order.addressSnapshot.street = 'Zmieniony adres 9';
  await apply(event());
  rows = (await db.query('SELECT * FROM "Delivery"')).rows;
  expect(rows.every((row) => row.address.street === 'Testowa 1')).toBe(true);
  const before = calls;
  dependencyStatus = 503;
  await apply(envelope);
  expect(calls).toBe(before);
});

it('cancels future undelivered days, preserves completed delivery and cannot resurrect by reordered confirmation', async () => {
  await apply();
  await db.query('UPDATE "Delivery" SET status=\'DELIVERED\' WHERE "deliveryDate"=$1', [
    dates[0].slice(0, 10),
  ]);
  order.status = 'CANCELLED';
  await applyOrderEvent(
    JSON.stringify(event('order.cancelled')),
    db,
    config,
    new Date('2030-01-16'),
  );
  let rows = (await db.query('SELECT status FROM "Delivery" ORDER BY "deliveryDate"')).rows;
  expect(rows.map((row) => row.status)).toEqual(['DELIVERED', ...Array(6).fill('CANCELLED')]);
  await apply(event());
  rows = (await db.query('SELECT status FROM "Delivery" ORDER BY "deliveryDate"')).rows;
  expect(rows.map((row) => row.status)).toEqual(['DELIVERED', ...Array(6).fill('CANCELLED')]);
});

it('stops unserved deliveries after a confirmed full refund and preserves completed days', async () => {
  await apply();
  await db.query('UPDATE "Delivery" SET status=\'DELIVERED\' WHERE "deliveryDate"=$1', [
    dates[0].slice(0, 10),
  ]);
  const change = event('order.status.changed');
  await apply({ ...change, payload: { ...change.payload, to: 'IN_PREPARATION' } } as typeof change);
  expect(calls).toBe(1);
  order.status = 'REFUNDED';
  const refund = event('order.status.changed');
  await apply({ ...refund, payload: { ...refund.payload, to: 'REFUNDED' } } as typeof refund);
  await apply();
  const result = await db.query('SELECT status FROM "Delivery" ORDER BY "deliveryDate"');
  expect(result.rows.map((row) => row.status)).toEqual([
    'DELIVERED',
    ...Array(6).fill('CANCELLED'),
  ]);
});

it('records a cancellation tombstone even before the confirmation consumer has created deliveries', async () => {
  order.status = 'CANCELLED';
  await apply(event('order.cancelled'));
  await apply(event());
  expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(0);
  expect((await db.query('SELECT status FROM "DeliveryOrder"')).rows).toEqual([
    { status: 'CANCELLED' },
  ]);
});

it('exposes own configurable windows and snapshots them only into new deliveries', async () => {
  await request(app).get('/api/v1/delivery/preferences').expect(401);
  const get = () =>
    request(app).get('/api/v1/delivery/preferences').auth(token, { type: 'bearer' });
  expect((await get().expect(200)).body.data).toEqual({
    timeWindowZone: 'UTC',
    timeWindowFrom: '06:00',
    timeWindowTo: '10:00',
  });
  await request(app)
    .patch('/api/v1/delivery/preferences')
    .auth(token, { type: 'bearer' })
    .send({ timeWindowFrom: '07:00', timeWindowTo: '09:30', timeWindowZone: 'Europe/Warsaw' })
    .expect(200);
  await apply();
  expect(
    (await db.query('SELECT DISTINCT "timeWindowFrom","timeWindowTo","timeWindowZone" FROM "Delivery"')).rows,
  ).toEqual([{ timeWindowFrom: '07:00', timeWindowTo: '09:30', timeWindowZone: 'Europe/Warsaw' }]);
  for (const body of [
    { timeWindowFrom: '25:00', timeWindowTo: '26:00' },
    { timeWindowFrom: '10:00', timeWindowTo: '06:00' },
    { timeWindowFrom: '07:00', timeWindowTo: '09:00', userId: randomUUID() },
  ])
    await request(app)
      .patch('/api/v1/delivery/preferences')
      .auth(token, { type: 'bearer' })
      .send(body)
      .expect(400);
  const other = issueAccessToken({ id: randomUUID(), role: 'CLIENT' }, jwtSecret);
  expect(
    (await request(app).get('/api/v1/delivery/preferences').auth(other, { type: 'bearer' })).body
      .data.timeWindowFrom,
  ).toBe('06:00');
  await request(app)
    .patch('/api/v1/delivery/preferences')
    .auth(token, { type: 'bearer' })
    .send({ timeWindowFrom: '08:00', timeWindowTo: '11:00' })
    .expect(200);
  await apply(event());
  expect((await db.query('SELECT DISTINCT "timeWindowFrom" FROM "Delivery"')).rows).toEqual([
    { timeWindowFrom: '07:00' },
  ]);
});

it('retries unavailable or invalid snapshots without a partial write and rolls back when ledger insertion fails', async () => {
  const envelope = event();
  dependencyStatus = 503;
  await expect(apply(envelope)).rejects.toThrow('unavailable');
  dependencyStatus = 200;
  order.userId = randomUUID();
  await expect(apply(envelope)).rejects.toThrow('identity');
  order = snapshot();
  order.items[0].slot = 'LUNCH';
  await expect(apply(envelope)).rejects.toThrow('slots');
  order = snapshot();
  expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(0);
  expect((await db.query('SELECT 1 FROM "ProcessedEvent"')).rowCount).toBe(0);
  await db.query(
    `CREATE FUNCTION fail_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected ledger failure'; END $$`,
  );
  await db.query(
    'CREATE TRIGGER fail_ledger BEFORE INSERT ON "ProcessedEvent" FOR EACH ROW EXECUTE FUNCTION fail_ledger()',
  );
  await expect(apply(envelope)).rejects.toThrow('injected ledger');
  expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(0);
  expect((await db.query('SELECT 1 FROM "DeliveryOrder"')).rowCount).toBe(0);
  await db.query('DROP TRIGGER fail_ledger ON "ProcessedEvent"');
  await apply(envelope);
  expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(7);
});

it('commits deliveries and ledger before acknowledging a real Redis Streams message', async () => {
  // Use a separate Redis DB; never flush the shared test database.
  const broker = new Redis({
    host: '127.0.0.1',
    port: Number(process.env.TEST_REDIS_PORT ?? 6380),
    password: process.env.TEST_REDIS_PASSWORD ?? 'test-only-password',
    db: 7,
  });
  try {
    await broker.flushdb();
    const stream = 'events:order.confirmed';
    await broker.xgroup('CREATE', stream, deliveryGroup, '0-0', 'MKSTREAM');
    const envelope = event();
    envelope.occurredAt = new Date().toISOString();
    const fields = ['event', JSON.stringify(envelope)],
      id = (await broker.xadd(stream, '*', ...fields))!;
    await broker.xreadgroup('GROUP', deliveryGroup, 'test', 'COUNT', 1, 'STREAMS', stream, '>');
    await processDeliveryEntry(db, broker, config, stream, id, fields);
    expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(7);
    expect(
      (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [envelope.eventId]))
        .rowCount,
    ).toBe(1);
    expect((await broker.xpending(stream, deliveryGroup, id, id, 1)) as unknown[]).toHaveLength(0);
    await processDeliveryEntry(db, broker, config, stream, id, fields);
    expect((await db.query('SELECT 1 FROM "Delivery"')).rowCount).toBe(7);
  } finally {
    await broker.flushdb();
    await broker.quit();
  }
});
