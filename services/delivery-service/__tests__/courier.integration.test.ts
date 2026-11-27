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
import { OrsClient, type Point } from '../src/ors-client.ts';
import { getMatrix } from '../src/matrix.ts';
import { NearestNeighborOptimizer } from '../src/nearest-neighbor.ts';
import { enqueueDeliveryReminders } from '../src/reminders.ts';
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
const send = (
  method: 'get' | 'post' | 'patch' | 'put',
  path: string,
  role = 'COURIER',
  id = courierId,
) => request(app)[method](path).auth(access(role, id), { type: 'bearer' });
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
    for (const file of [
      '202611110001_orders',
      '202611110002_order_states',
      '202611110003_saga',
      '202611250001_discount_codes',
      '202611250002_checkout_cancellations',
      '202611260001_subscriptions',
      '202611260002_subscription_reminders',
      '202611260003_subscription_orders',
      '202611260004_renewal_payment_jobs',
    ])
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
    'TRUNCATE "RouteStop","Route","Courier","Delivery","DeliveryOrder","OutboxEvent","DistanceMatrixCache" CASCADE',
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
const allocation = '/api/v1/admin/routes/allocate';
const profilePath = (id: string) => `/api/v1/admin/routes/couriers/${id}`;
const setProfile = (
  id: string,
  data: { capacityBoxes: number; workTo?: string; area?: number[] },
) =>
  send('put', profilePath(id), 'ADMIN').send({
    workFrom: '06:00',
    workTo: '12:00',
    area: null,
    ...data,
  });

it('restricts courier setup and multi-route allocation to admins and assigns 60 stops once', async () => {
  const courierIds = [courierId, otherCourierId, randomUUID()];
  const date = clock.toISOString().slice(0, 10);
  await request(app).put(profilePath(courierId)).send({}).expect(401);
  await request(app).get(profilePath(courierId)).expect(401);
  await send('get', profilePath(courierId), 'COURIER').expect(403);
  await send('get', profilePath('invalid'), 'ADMIN').expect(400);
  const unconfigured = await send('get', profilePath(courierId), 'ADMIN').expect(200);
  expect(unconfigured.body.data).toBeNull();
  await send('put', profilePath(courierId), 'COURIER').send({}).expect(403);
  await request(app).post(allocation).send({ date, courierIds }).expect(401);
  await send('post', allocation, 'CLIENT').send({ date, courierIds }).expect(403);
  await send('post', allocation, 'ADMIN').send({ date, courierIds }).expect(400);
  await setProfile(courierId, { capacityBoxes: 100, area: [22, 52, 21, 53] }).expect(400);
  const areas = [
    [20.9, 51.9, 21.03, 52.1],
    [21.03, 51.9, 21.08, 52.1],
    [21.08, 51.9, 21.13, 52.1],
  ];
  for (const [index, id] of courierIds.entries())
    await setProfile(id, { capacityBoxes: 100, area: areas[index] }).expect(200);
  const configured = await send('get', profilePath(courierId.toUpperCase()), 'ADMIN').expect(200);
  expect(configured.headers['cache-control']).toBe('no-store');
  expect(configured.body.data).toEqual({
    id: courierId,
    capacityBoxes: 100,
    workFrom: '06:00',
    workTo: '12:00',
    area: areas[0],
  });
  const stops = [];
  for (let index = 0; index < 60; index++) {
    const point = ((index % 20) + 1) / 10 + Math.floor(index / 20) * 5;
    stops.push({
      id: await seedDelivery(point),
      point: [Number((21 + point / 100).toFixed(6)), 52] as Point,
    });
  }

  await setProfile(courierId, { capacityBoxes: 99, area: areas[0] }).expect(200);
  await send('post', allocation, 'ADMIN').send({ date, courierIds }).expect(400);
  await setProfile(courierId, { capacityBoxes: 100, area: areas[0], workTo: '06:30' }).expect(200);
  await send('post', allocation, 'ADMIN').send({ date, courierIds }).expect(400);
  expect((await db.query('SELECT id FROM "Route"')).rowCount).toBe(0);
  expect((await db.query('SELECT id FROM "OutboxEvent"')).rowCount).toBe(0);
  await setProfile(courierId, { capacityBoxes: 100, area: areas[0] }).expect(200);
  const { body } = await send('post', allocation, 'ADMIN').send({ date, courierIds }).expect(201);
  expect(body.data).toHaveLength(3);
  const assigned = new Set<string>();
  let sumDistanceM = 0,
    sumDurationS = 0,
    lastReturnDurationS = 0;
  for (const { route, stops: allocatedStops, boxCount } of body.data) {
    expect(courierIds).toContain(route.courierId);
    expect(boxCount).toBe(100);
    expect(allocatedStops).toHaveLength(20);
    expect(new Set(allocatedStops.map((stop: { deliveryId: string }) => stop.deliveryId))).toEqual(
      new Set(
        stops
          .slice(
            courierIds.indexOf(route.courierId) * 20,
            (courierIds.indexOf(route.courierId) + 1) * 20,
          )
          .map(({ id }) => id),
      ),
    );
    for (const { deliveryId } of allocatedStops) {
      expect(assigned.has(deliveryId)).toBe(false);
      assigned.add(deliveryId);
    }
    sumDistanceM += route.totalDistanceM;
    sumDurationS += route.totalDurationS;
    lastReturnDurationS = Math.max(lastReturnDurationS, route.totalDurationS);
    await send('get', '/api/v1/routes/today', 'COURIER', route.courierId).expect(200);
  }
  expect(assigned.size).toBe(60);
  expect(
    (await db.query('SELECT id FROM "OutboxEvent" WHERE type=\'delivery.scheduled\'')).rowCount,
  ).toBe(60);
  await send('post', allocation, 'ADMIN').send({ date, courierIds }).expect(400);

  // One all-stop route serves as an offline baseline beyond the live matrix limit.
  const offlineOrs = new OrsClient({ ...apiDependencies.ors.config, maxPairs: 61 ** 2 }, broker);
  const depot = apiDependencies.depot;
  const matrix = await getMatrix(db, offlineOrs, [depot, ...stops.map(({ point }) => point)]);
  const single = new NearestNeighborOptimizer().solve(depot, stops, matrix);
  expect(single.sequence).toHaveLength(62);
  console.log('I-090 local comparison', {
    oneCourier: { distanceM: single.totalDistance, durationS: single.totalDuration + 60 * 300 },
    threeCouriers: { sumDistanceM, sumDurationS, lastReturnDurationS },
  });
});

it('rolls back every route when one courier already has a route on the requested day', async () => {
  const [first, second] = [courierId, otherCourierId].sort();
  const date = clock.toISOString().slice(0, 10);
  await seedDelivery(1);
  await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
    .send({ date, courierId: second })
    .expect(201);
  await setProfile(first, { capacityBoxes: 5 }).expect(200);
  await setProfile(second, { capacityBoxes: 5 }).expect(200);
  await seedDelivery(2);
  await seedDelivery(3);
  await send('post', allocation, 'ADMIN')
    .send({ date, courierIds: [first, second] })
    .expect(409);
  expect((await db.query('SELECT "courierId" FROM "Route"')).rows).toEqual([{ courierId: second }]);
  expect((await db.query('SELECT id FROM "Delivery" WHERE status=\'SCHEDULED\'')).rowCount).toBe(2);
  expect((await db.query('SELECT id FROM "OutboxEvent"')).rowCount).toBe(1);
});
it.each(['NEAREST_NEIGHBOR_MULTI_START', 'NEAREST_NEIGHBOR_2OPT'])(
  'checks the algorithm and stores the administrator’s %s choice',
  async (algorithm) => {
    await seedDelivery(1);
    await seedDelivery(2);
    const input = { date: clock.toISOString().slice(0, 10), courierId };
    await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
      .send({ ...input, algorithm: 'INVALID' })
      .expect(400);
    const response = await send('post', '/api/v1/admin/routes/generate', 'ADMIN')
      .send({ ...input, algorithm })
      .expect(201);
    const route = response.body.data.route;
    expect(route.algorithm).toBe(algorithm);
    expect(
      (await db.query('SELECT algorithm FROM "Route" WHERE id=$1', [route.id])).rows[0].algorithm,
    ).toBe(algorithm);
    expect(response.body.data.stops).toHaveLength(2);
  },
);

it('shows only the customer’s deliveries and reads ETA from the generated route', async () => {
  const owned = await seedDelivery(1);
  const foreign = await seedDelivery(2);
  await db.query('UPDATE "Delivery" SET "userId"=$2 WHERE id=$1', [foreign, randomUUID()]);
  await request(app).get('/api/v1/deliveries').expect(401);
  await send('get', `/api/v1/deliveries/${foreign}`, 'CLIENT', customerId).expect(404);
  await send('get', '/api/v1/deliveries?userId=other', 'CLIENT', customerId).expect(400);
  const read = () => send('get', `/api/v1/deliveries/${owned}`, 'CLIENT', customerId).expect(200);
  expect((await read()).body.data).toMatchObject({ status: 'SCHEDULED', estimatedAt: null });
  const route = await generate();
  const stop = route.stops.find((item: { deliveryId: string }) => item.deliveryId === owned);
  const listing = await send('get', '/api/v1/deliveries?limit=1', 'CLIENT', customerId).expect(200);
  expect(listing.body).toMatchObject({
    data: [{ id: owned, status: 'ASSIGNED', estimatedAt: stop.estimatedAt }],
    meta: { page: 1, limit: 1, hasNextPage: false },
  });
  expect((await read()).body.data.estimatedAt).toBe(stop.estimatedAt);
  expect(JSON.stringify(listing.body)).not.toMatch(/hidden@example.com|latitude|courierId/);
});
it('lets the owner move one day before the cutoff and schedules only the new date', async () => {
  const orderId = randomUUID();
  const id = await seedDelivery(1, '2030-01-19', orderId);
  await seedDelivery(2, '2030-01-20', orderId);
  const path = `/api/v1/deliveries/${id}/date`;
  const move = (date: string, owner = customerId) =>
    send('patch', path, 'CLIENT', owner).send({ date });
  await request(app).patch(path).send({ date: '2030-01-24' }).expect(401);
  await move('2030-01-24', randomUUID()).expect(404);
  await move('2030-02-19').expect(409);
  await move('2030-01-20').expect(409);
  const changed = (await move('2030-01-24').expect(200)).body.data;
  expect(changed).toMatchObject({
    deliveryDate: '2030-01-24',
    originalDate: '2030-01-19',
    rescheduleUntil: '2030-01-22T00:00:00.000Z',
    canReschedule: true,
  });
  await move('2030-01-24').expect(200);
  const stops = (date: string) =>
    send('get', `/api/v1/admin/deliveries?date=${date}`, 'ADMIN').expect(200);
  expect((await stops('2030-01-19')).body.data).toEqual([]);
  expect((await stops('2030-01-24')).body.data).toMatchObject([{ id }]);
  expect(await enqueueDeliveryReminders(db, new Date('2030-01-18T08:00:00Z'))).toBe(0);
  expect(await enqueueDeliveryReminders(db, new Date('2030-01-23T08:00:00Z'))).toBe(1);
  clock = new Date('2030-01-22T00:00:00.001Z');
  await move('2030-01-25').expect(409);
});

it('only exposes route maps to their owner or admin and compares routes without assigning stops', async () => {
  await seedDelivery(1);
  await seedDelivery(2);
  const compare = '/api/v1/admin/routes/compare?date=2030-01-15';
  await send('get', compare, 'COURIER').expect(403);
  const comparison = (await send('get', compare, 'ADMIN').expect(200)).body.data;
  expect(comparison.paths.map((path: { algorithm: string }) => path.algorithm)).toEqual([
    'NEAREST_NEIGHBOR',
    'NEAREST_NEIGHBOR_2OPT',
  ]);
  expect(comparison.stops).toHaveLength(2);
  expect((await db.query('SELECT id FROM "Route"')).rowCount).toBe(0);
  expect((await db.query('SELECT id FROM "Delivery" WHERE status=\'SCHEDULED\'')).rowCount).toBe(2);
  const route = await generate();
  const path = `/api/v1/routes/${route.route.id}/map`;
  await request(app).get(path).expect(401);
  await send('get', path, 'CLIENT', customerId).expect(403);
  await send('get', path, 'COURIER', otherCourierId).expect(403);
  const geometry = (await send('get', path).expect(200)).body.data;
  expect(geometry.paths[0].source).toBe('MOCK');
  expect(geometry.paths[0].coordinates).toEqual([
    geometry.depot,
    ...geometry.stops.map((stop: { point: unknown }) => stop.point),
    geometry.depot,
  ]);
  expect(geometry.stops.map((stop: { sequence: number }) => stop.sequence)).toEqual([1, 2]);
  expect(geometry.stops[0]).toMatchObject({
    address: expect.stringContaining('Warszawa'),
    estimatedAt: expect.any(String),
    status: 'ASSIGNED',
  });
  expect(JSON.stringify(geometry)).not.toContain('hidden@example.com');
  await send('get', path, 'ADMIN').expect(200);
});

it('queues one next-day reminder across workers and subsequent route generation', async () => {
  const eligible = await seedDelivery(1);
  const cancelled = await seedDelivery(2);
  await seedDelivery(3, '2030-01-16');
  await db.query('UPDATE "Delivery" SET status=\'CANCELLED\' WHERE id=$1', [cancelled]);
  const previousDay = new Date('2030-01-14T09:00:00Z');
  expect(await enqueueDeliveryReminders(db, new Date('2030-01-14T07:59:00Z'))).toBe(0);
  const attempts = await Promise.all([
    enqueueDeliveryReminders(db, previousDay),
    enqueueDeliveryReminders(db, previousDay),
  ]);
  expect(attempts.reduce((total, count) => total + count)).toBe(1);
  await generate();
  expect(await enqueueDeliveryReminders(db, previousDay)).toBe(0);
  const reminders = (
    await db.query('SELECT payload FROM "OutboxEvent" WHERE type=\'delivery.reminder\'')
  ).rows;
  expect(reminders).toEqual([
    {
      payload: expect.objectContaining({
        type: 'delivery.reminder',
        payload: expect.objectContaining({
          deliveryId: eligible,
          userId: customerId,
          deliveryDate: '2030-01-15',
        }),
      }),
    },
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
it('delivers seven daily routes including a rescheduled day through the real outbox/Redis/Saga pipeline', async () => {
  realOrders = true;
  const today = new Date(new Date().toISOString().slice(0, 10)),
    first = new Date(today.getTime() - 8 * 86400000),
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
  for (const [index, date] of dates.entries()) {
    const original = date.toISOString().slice(0, 10);
    let day = original;
    const deliveryId = await seedDelivery(1, original, orderId);
    if (index === 6) {
      day = new Date(today.getTime() - 86400000).toISOString().slice(0, 10);
      clock = new Date(date.getTime() - 3 * 86400000);
      await send('patch', `/api/v1/deliveries/${deliveryId}/date`, 'CLIENT', customerId)
        .send({ date: day })
        .expect(200);
    }
    clock = new Date(`${day}T04:00:00Z`);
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
