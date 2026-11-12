import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { migrateDelivery } from '../src/database.ts';
import { loadOrsConfig } from '../src/ors-config.ts';
import { OrsClient } from '../src/ors-client.ts';
import { planNearestNeighborRoute } from '../src/route-planning.ts';
const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `route_nn_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url }),
  db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380');
const ors = new OrsClient(loadOrsConfig({ ORS_MOCK: 'true' }), redis);
const userId = randomUUID(),
  date = '2030-01-15',
  courierId = randomUUID();
async function delivery(point: number, deliveryDate = date) {
  const id = randomUUID(),
    orderId = randomUUID();
  await db.query(
    'INSERT INTO "DeliveryOrder" ("orderId","userId",status) VALUES ($1,$2,\'CONFIRMED\')',
    [orderId, userId],
  );
  await db.query(
    'INSERT INTO "Delivery" (id,"orderId","userId","deliveryDate",address,"geocodingStatus",longitude,latitude,"timeWindowFrom","timeWindowTo") VALUES ($1,$2,$3,$4,\'{}\'::jsonb,\'VERIFIED\',$5,52,\'06:00\',\'10:00\')',
    [id, orderId, userId, deliveryDate, 21 + point / 100],
  );
  return id;
}
function input(ids: string[], courier = courierId) {
  return {
    courierId: courier,
    date,
    departureAt: `${date}T06:00:00Z`,
    depot: [21, 52] as [number, number],
    deliveryIds: ids,
  };
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await migrateDelivery(db);
});
beforeEach(async () => {
  await db.query(
    'TRUNCATE "RouteStop","Route","Delivery","DeliveryOrder","DistanceMatrixCache" CASCADE',
  );
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});
it('saves ordered stops, frozen matrix provenance, return leg and arrival times including five-minute service stops', async () => {
  const first = await delivery(1),
    second = await delivery(2);
  const result = await planNearestNeighborRoute(db, ors, input([second, first]));
  expect(result.stops.map((stop) => stop.deliveryId)).toEqual([first, second]);
  expect(result.route).toMatchObject({
    algorithm: 'NEAREST_NEIGHBOR',
    stopCount: 2,
    matrixSource: 'MOCK',
    serviceDurationS: 600,
    courierId,
  });
  expect(result.route.totalDistanceM).toBe(
    result.stops.reduce((sum, stop) => sum + stop.legDistanceM, 0) + result.route.returnDistanceM,
  );
  expect(result.route.totalDurationS).toBe(result.route.drivingDurationS + 600);
  expect(result.stops[0].estimatedAt.getTime()).toBe(
    Date.parse(`${date}T06:00:00Z`) + result.stops[0].legDurationS * 1000,
  );
  expect(result.stops[1].estimatedAt.getTime() - result.stops[0].estimatedAt.getTime()).toBe(
    (300 + result.stops[1].legDurationS) * 1000,
  );
  expect((await db.query('SELECT DISTINCT status FROM "Delivery"')).rows).toEqual([
    { status: 'ASSIGNED' },
  ]);
  expect(
    (await db.query('SELECT sequence FROM "RouteStop" ORDER BY sequence')).rows.map(
      (row) => row.sequence,
    ),
  ).toEqual([1, 2]);
});
it('keeps assignment and route atomic if stop insertion fails', async () => {
  const id = await delivery(1);
  await db.query(
    `CREATE FUNCTION fail_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected stop failure'; END $$`,
  );
  await db.query(
    'CREATE TRIGGER fail_stop BEFORE INSERT ON "RouteStop" FOR EACH ROW EXECUTE FUNCTION fail_stop()',
  );
  await expect(planNearestNeighborRoute(db, ors, input([id]))).rejects.toThrow('injected stop');
  expect((await db.query('SELECT 1 FROM "Route"')).rowCount).toBe(0);
  expect((await db.query('SELECT status FROM "Delivery" WHERE id=$1', [id])).rows[0].status).toBe(
    'SCHEDULED',
  );
  await db.query('DROP TRIGGER fail_stop ON "RouteStop"');
  await planNearestNeighborRoute(db, ors, input([id]));
});
it('rejects another delivery day and a second route for the same courier/day without partial assignment', async () => {
  const wrong = await delivery(1, '2030-01-16');
  await expect(planNearestNeighborRoute(db, ors, input([wrong]))).rejects.toMatchObject({
    statusCode: 409,
  });
  expect((await db.query('SELECT 1 FROM "Route"')).rowCount).toBe(0);
  const first = await delivery(1),
    second = await delivery(2);
  await planNearestNeighborRoute(db, ors, input([first]));
  await expect(planNearestNeighborRoute(db, ors, input([second]))).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(
    (await db.query('SELECT status FROM "Delivery" WHERE id=$1', [second])).rows[0].status,
  ).toBe('SCHEDULED');
});
it('allows only one courier to atomically claim a shared stop under concurrent planning', async () => {
  const id = await delivery(1);
  const results = await Promise.allSettled([
    planNearestNeighborRoute(db, ors, input([id])),
    planNearestNeighborRoute(db, ors, input([id], randomUUID())),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect((await db.query('SELECT 1 FROM "RouteStop"')).rowCount).toBe(1);
});
