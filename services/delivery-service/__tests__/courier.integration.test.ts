import { issueAccessToken } from '@nutriplan/common';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import Redis from 'ioredis';
import request from 'supertest';
import { jest } from '@jest/globals';
import { createSqlAdapter, publishOutbox } from '@nutriplan/common';
import { orderMealSlots } from '@nutriplan/contracts';
import { migrateDelivery } from '../src/database.ts';
import { createDeliveryApp } from '../src/app.ts';
import { loadOrsConfig } from '../src/ors-config.ts';
import { OrsClient } from '../src/ors-client.ts';
import { createOrdersDatabase } from '../../orders-service/src/database.ts';
import { createOrdersApp } from '../../orders-service/src/app.ts';
import { createSagaConsumer } from '../../orders-service/src/saga-consumer.ts';

const base = new URL(
  process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
);
base.searchParams.delete('schema');
const schema = `courier_${randomUUID().replaceAll('-', '')}`,
  ordersSchema = `${schema}_orders`;
const admin = new Pool({ connectionString: base.toString() }),
  db = new Pool({ connectionString: base.toString(), options: `-c search_path=${schema}` });
const ordersUrl = new URL(base);
ordersUrl.searchParams.set('schema', ordersSchema);
const ordersDb = createOrdersDatabase(ordersUrl.toString());
const broker = new Redis({
  host: '127.0.0.1',
  port: Number(process.env.TEST_REDIS_PORT ?? 6380),
  password: process.env.TEST_REDIS_PASSWORD ?? 'test-only-password',
  db: 9,
});
const jwtSecret = 'courier-test-jwt-secret-0123456789abcdef',
  serviceToken = 'courier-test-service-token-0123456789';
const courierId = randomUUID(),
  otherCourierId = randomUUID(),
  customerId = randomUUID();
const access = (role = 'COURIER', id = courierId) =>
  issueAccessToken({ id: id, role: role }, jwtSecret);
const config = {
  port: 3003,
  databaseUrl: 'unused',
  redisUrl: 'unused',
  jwtSecret,
  serviceToken,
  usersUrl: 'http://users.test',
  recommendationsUrl: 'http://reco.test',
  allowedOrigins: [],
};
const ordersApp = createOrdersApp({ db: ordersDb, config });
let clock = new Date('2030-01-15T08:00:00Z'),
  orderStatus = 'OUT_FOR_DELIVERY',
  courierActive = true,
  offline = false,
  realOrders = false;
const apiDependencies = {
  ors: new OrsClient(loadOrsConfig({ ORS_MOCK: 'true' }), broker),
  serviceToken,
  usersUrl: 'http://users.test',
  ordersUrl: 'http://orders.test',
  depot: [21, 52] as [number, number],
  now: () => clock,
  fetchImpl: (async (resource: string | URL | Request, options?: RequestInit) => {
    expect(options?.headers).toEqual({ 'X-Service-Token': serviceToken });
    if (offline) throw new Error('Dependency offline');
    const url = new URL(String(resource));
    if (url.host === 'users.test')
      return Response.json({
        data: { id: url.pathname.split('/')[3], role: 'COURIER', isActive: courierActive },
      });
    if (realOrders) {
      const response = await request(ordersApp)
        .get(url.pathname)
        .set('X-Service-Token', serviceToken);
      return Response.json(response.body, { status: response.status });
    }
    return Response.json({ data: { id: url.pathname.split('/').at(-1), status: orderStatus } });
  }) as typeof fetch,
};
const app = createDeliveryApp({ db, jwtSecret, pingRedis: () => broker.ping(), apiDependencies });
const publicationDb = createSqlAdapter((sql, values) => db.query(sql, values));
const send = (method: 'get' | 'post' | 'patch', path: string, role = 'COURIER', id = courierId) =>
  request(app)[method](path).auth(access(role, id), { type: 'bearer' });
async function seedDelivery(
  point = 1,
  date = clock.toISOString().slice(0, 10),
  orderId = randomUUID(),
) {
  const id = randomUUID();
  await db.query(
    'INSERT INTO "DeliveryOrder" ("orderId","userId",status) VALUES ($1,$2,\'CONFIRMED\') ON CONFLICT DO NOTHING',
    [orderId, customerId],
  );
  await db.query(
    'INSERT INTO "Delivery" (id,"orderId","userId","deliveryDate",address,"geocodingStatus",longitude,latitude,"timeWindowFrom","timeWindowTo") VALUES ($1,$2,$3,$4,$5,\'VERIFIED\',$6,52,\'06:00\',\'10:00\')',
    [
      id,
      orderId,
      customerId,
      date,
      JSON.stringify({
        street: `Testowa ${point}`,
        city: 'Warszawa',
        postalCode: '00-001',
        email: 'hidden@example.com',
      }),
      21 + point / 100,
    ],
  );
  return id;
}
async function generate() {
  const response = await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
    .send({ date: clock.toISOString().slice(0, 10), courierId })
    .expect(201);
  return response.body.data;
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.query(`CREATE SCHEMA "${ordersSchema}"`);
  await migrateDelivery(db);
  const tx = await admin.connect();
  try {
    await tx.query(`SET search_path TO "${ordersSchema}"`);
    for (const file of ['202611110001_orders', '202611110002_order_states', '202611110003_saga'])
      await tx.query(
        await readFile(
          new URL(`../../orders-service/prisma/migrations/${file}/migration.sql`, import.meta.url),
          'utf8',
        ),
      );
  } finally {
    tx.release();
  }
});
beforeEach(async () => {
  await db.query(
    'TRUNCATE "RouteStop","Route","Delivery","DeliveryOrder","OutboxEvent","DistanceMatrixCache" CASCADE',
  );
  await broker.flushdb();
  clock = new Date('2030-01-15T08:00:00Z');
  orderStatus = 'OUT_FOR_DELIVERY';
  courierActive = true;
  offline = false;
  realOrders = false;
});
afterAll(async () => {
  await broker.flushdb();
  await broker.quit();
  await db.end();
  await ordersDb.$disconnect();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.query(`DROP SCHEMA "${ordersSchema}" CASCADE`);
  await admin.end();
});
it('restricts generation to admins and route reads to the assigned courier or an admin', async () => {
  await seedDelivery(1);
  await seedDelivery(2);
  await request(app).post('/api/v1/admin/routes/generate').send({}).expect(401);
  await send('post', '/api/v1/admin/routes/generate', 'CLIENT').send({}).expect(403);
  courierActive = false;
  await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
    .send({ date: '2030-01-15', courierId })
    .expect(400);
  courierActive = true;
  const view = await generate(),
    id = view.route.id;
  expect(view.route.status).toBe('PLANNED');
  expect(view.stops).toHaveLength(2);
  expect(JSON.stringify(view)).not.toContain('hidden@example.com');
  await send('get', `/api/v1/routes/${id}`, 'CLIENT').expect(403);
  await send('get', '/api/v1/routes/today', 'CLIENT').expect(403);
  await send('get', `/api/v1/routes/${id}`, 'COURIER', otherCourierId).expect(403);
  expect(
    (await send('get', '/api/v1/routes/today', 'COURIER', otherCourierId).expect(200)).body.data,
  ).toBeNull();
  expect((await send('get', '/api/v1/routes/today').expect(200)).body.data.route.id).toBe(id);
  await send('get', `/api/v1/routes/${id}`, 'ADMIN').expect(200);
  expect((await db.query('SELECT type FROM "OutboxEvent"')).rows.map((row) => row.type)).toEqual([
    'delivery.scheduled',
    'delivery.scheduled',
  ]);
});
it('requires prepared orders and the current route date, including canonical UUID validation', async () => {
  await seedDelivery();
  const view = await generate(),
    id = view.route.id,
    stopId = view.stops[0].id;
  await send('patch', `/api/v1/routes/${id}/stops/${stopId}/complete`).expect(409);
  orderStatus = 'CONFIRMED';
  await send('post', `/api/v1/routes/${id}/start`).expect(409);
  offline = true;
  await send('post', `/api/v1/routes/${id}/start`).expect(503);
  offline = false;
  orderStatus = 'OUT_FOR_DELIVERY';
  await send('post', `/api/v1/routes/${id}/start`).send({ startedAt: '2099-01-01' }).expect(400);
  await send('post', `/api/v1/routes/${id}/start`).expect(200);
  orderStatus = 'CONFIRMED';
  await send(
    'patch',
    `/api/v1/routes/${id.toUpperCase()}/stops/${stopId.toUpperCase()}/complete`,
  ).expect(409);
  orderStatus = 'OUT_FOR_DELIVERY';
  await send('patch', `/api/v1/routes/${id}/stops/${stopId}/complete`)
    .send({ deliveredAt: '2099-01-01' })
    .expect(400);
  clock = new Date('2030-01-16T08:00:00Z');
  await send('patch', `/api/v1/routes/${id}/stops/${stopId}/complete`).expect(409);
  expect((await db.query('SELECT status FROM "Delivery"')).rows[0].status).toBe('IN_TRANSIT');
});
it('completes stops in sequence, adjusts delayed ETA, and persists exactly one completion event on retries', async () => {
  await seedDelivery(1);
  await seedDelivery(2);
  const view = await generate(),
    id = view.route.id;
  const started = (await send('post', `/api/v1/routes/${id}/start`).expect(200)).body.data;
  expect(started.route.status).toBe('IN_PROGRESS');
  expect(started.stops.every((stop: { status: string }) => stop.status === 'IN_TRANSIT')).toBe(
    true,
  );
  const [first, second] = started.stops;
  await send('patch', `/api/v1/routes/${id}/stops/${second.id}/complete`).expect(409);
  clock = new Date(Date.parse(first.estimatedAt) + 45 * 60000);
  const completed = (
    await send('patch', `/api/v1/routes/${id}/stops/${first.id}/complete`).expect(200)
  ).body.data;
  expect(completed.stops[0].status).toBe('DELIVERED');
  expect(Date.parse(completed.stops[1].estimatedAt)).toBeGreaterThan(
    Date.parse(second.estimatedAt) + 30 * 60000,
  );
  expect(completed.route.delaySeconds).toBeGreaterThan(0);
  const event = (
    await db.query('SELECT payload FROM "OutboxEvent" WHERE type=\'delivery.completed\'')
  ).rows[0].payload;
  expect(event.payload).toMatchObject({
    deliveryId: first.deliveryId,
    deliveryDate: '2030-01-15',
    deliveredAt: clock.toISOString(),
  });
  offline = true;
  await send('patch', `/api/v1/routes/${id}/stops/${first.id}/complete`).expect(200);
  clock = new Date('2030-01-16T08:00:00Z');
  await send('patch', `/api/v1/routes/${id}/stops/${first.id}/complete`).expect(200);
  offline = false;
  expect(
    (await db.query('SELECT 1 FROM "OutboxEvent" WHERE type=\'delivery.completed\'')).rowCount,
  ).toBe(1);
  clock = new Date(Date.parse(completed.stops[1].estimatedAt) + 10 * 60000);
  expect(
    (await send('patch', `/api/v1/routes/${id}/stops/${second.id}/complete`).expect(200)).body.data
      .route.status,
  ).toBe('COMPLETED');
});
it('rolls back delivery and stop completion if transactional outbox insertion fails', async () => {
  await seedDelivery();
  const view = await generate(),
    id = view.route.id,
    stop = view.stops[0];
  await send('post', `/api/v1/routes/${id}/start`).expect(200);
  await db.query(
    `CREATE FUNCTION fail_completed_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='delivery.completed' THEN RAISE EXCEPTION 'injected outbox failure'; END IF; RETURN NEW; END $$`,
  );
  await db.query(
    'CREATE TRIGGER fail_completed BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION fail_completed_event()',
  );
  await send('patch', `/api/v1/routes/${id}/stops/${stop.id}/complete`).expect(500);
  expect((await db.query('SELECT status,"eventSequence" FROM "Delivery"')).rows[0]).toEqual({
    status: 'IN_TRANSIT',
    eventSequence: 1,
  });
  expect((await db.query('SELECT "completedAt" FROM "RouteStop"')).rows[0].completedAt).toBeNull();
  await db.query('DROP TRIGGER fail_completed ON "OutboxEvent"');
  await send('patch', `/api/v1/routes/${id}/stops/${stop.id}/complete`).expect(200);
  const failing = {
    xadd: jest.fn(async () => {
      throw new Error('Redis down');
    }),
  } as unknown as Redis;
  await publishOutbox(publicationDb, failing, { paused: false });
  expect((await db.query('SELECT DISTINCT status FROM "OutboxEvent"')).rows).toEqual([
    { status: 'PENDING' },
  ]);
  await db.query('UPDATE "OutboxEvent" SET "nextAttemptAt"=NULL');
  await publishOutbox(publicationDb, broker, { paused: false });
  expect(await broker.xlen('events:delivery.completed')).toBe(1);
});
it('delivers seven daily routes through the real outbox/Redis/Saga pipeline and completes the order once', async () => {
  realOrders = true;
  const today = new Date(new Date().toISOString().slice(0, 10)),
    first = new Date(today.getTime() - 7 * 86400000),
    orderId = randomUUID();
  const dates = Array.from(
    { length: 7 },
    (_, index) => new Date(first.getTime() + index * 86400000),
  );
  await ordersDb.order.create({
    data: {
      id: orderId,
      orderNumber: `COURIER-${orderId}`,
      userId: customerId,
      mealPlanId: randomUUID(),
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      status: 'OUT_FOR_DELIVERY',
      subtotalPln: 35000,
      totalPln: 35000,
      startDate: first,
      endDate: dates[6],
      addressSnapshot: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
      offerSnapshot: {},
      checkoutStartedAt: new Date(first.getTime() - 3 * 86400000),
      createdAt: new Date(first.getTime() - 3 * 86400000),
      items: {
        create: dates.flatMap((deliveryDate) =>
          orderMealSlots.map((slot) => ({
            deliveryDate,
            slot,
            mealId: randomUUID(),
            mealName: 'Fixture meal',
            unitPricePln: 1000,
            quantity: 1,
          })),
        ),
      },
      history: {
        create: {
          from: 'IN_PREPARATION',
          to: 'OUT_FOR_DELIVERY',
          sequence: 1,
          reason: 'Prepared fixture',
        },
      },
    },
  });
  const warn = jest.fn(),
    saga = createSagaConsumer(ordersDb, broker, config, 'delivery-integration', warn);
  for (const date of dates) {
    const day = date.toISOString().slice(0, 10);
    clock = new Date(`${day}T04:00:00Z`);
    await seedDelivery(1, day, orderId);
    const view = await generate();
    clock = new Date(`${day}T06:00:00Z`);
    await send('post', `/api/v1/routes/${view.route.id}/start`).expect(200);
    clock = new Date(`${day}T06:30:00Z`);
    await send(
      'patch',
      `/api/v1/routes/${view.route.id}/stops/${view.stops[0].id}/complete`,
    ).expect(200);
    await publishOutbox(publicationDb, broker, { paused: false });
    await saga();
  }
  expect(warn).not.toHaveBeenCalled();
  expect((await ordersDb.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe(
    'DELIVERED',
  );
  expect(await ordersDb.completedDelivery.count({ where: { orderId } })).toBe(7);
  expect(await ordersDb.orderStatusHistory.count({ where: { orderId, to: 'DELIVERED' } })).toBe(1);
  const saved = (
    await db.query('SELECT payload FROM "OutboxEvent" WHERE type=\'delivery.completed\' LIMIT 1')
  ).rows[0].payload;
  await broker.xadd('events:delivery.completed', '*', 'event', JSON.stringify(saved));
  await saga();
  expect(await ordersDb.completedDelivery.count({ where: { orderId } })).toBe(7);
  expect(await ordersDb.orderStatusHistory.count({ where: { orderId, to: 'DELIVERED' } })).toBe(1);
});

it('blocks foreign route mutations, non-courier actors and cross-route stop IDs without side effects', async () => {
  await seedDelivery();
  const own = await generate(),
    id = own.route.id;
  await seedDelivery(2);
  const second = (
    await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
      .send({ date: '2030-01-15', courierId: otherCourierId })
      .expect(201)
  ).body.data;
  await send('post', `/api/v1/routes/${id}/start`, 'COURIER', otherCourierId).expect(403);
  await send(
    'patch',
    `/api/v1/routes/${id}/stops/${own.stops[0].id}/complete`,
    'COURIER',
    otherCourierId,
  ).expect(403);
  for (const role of ['CLIENT', 'ADMIN']) {
    await send('post', `/api/v1/routes/${id}/start`, role).expect(403);
    await send('patch', `/api/v1/routes/${id}/stops/${own.stops[0].id}/complete`, role).expect(403);
  }
  for (const role of ['CLIENT', 'COURIER']) {
    await send('get', '/api/v1/admin/deliveries?date=2030-01-15', role).expect(403);
    await send('post', '/api/v1/admin/routes/generate', role)
      .send({ date: '2030-01-15', courierId })
      .expect(403);
  }
  expect((await send('get', `/api/v1/routes/${id}`).expect(200)).body.data.route.status).toBe(
    'PLANNED',
  );
  await send('post', `/api/v1/routes/${id}/start`).expect(200);
  await send('patch', `/api/v1/routes/${id}/stops/${second.stops[0].id}/complete`).expect(404);
  expect(
    (
      await db.query(
        'SELECT COUNT(*)::int AS count FROM "OutboxEvent" WHERE type=\'delivery.completed\'',
      )
    ).rows[0].count,
  ).toBe(0);
});

it('lists administrator deliveries only for the requested day', async () => {
  const id = await seedDelivery();
  const response = await send('get', '/api/v1/admin/deliveries?date=2030-01-15', 'ADMIN').expect(
    200,
  );
  expect(response.body.data.map((delivery: { id: string }) => delivery.id)).toEqual([id]);
  const otherDay = await send('get', '/api/v1/admin/deliveries?date=2030-01-16', 'ADMIN').expect(
    200,
  );
  expect(otherDay.body.data).toEqual([]);
});
