import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { migrateDelivery } from '../src/database.ts';
import { loadOrsConfig } from '../src/ors-config.ts';
import { OrsClient, type Point } from '../src/ors-client.ts';
import { getMatrix, deliveryMatrix, haversine } from '../src/matrix.ts';
import { geocodePending } from '../src/geocoding.ts';
const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `ors_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url }),
  db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const redis = new Redis({
  host: '127.0.0.1',
  port: Number(process.env.TEST_REDIS_PORT ?? 6380),
  password: process.env.TEST_REDIS_PASSWORD ?? 'test-only-password',
  db: 8,
});
const points: Point[] = [
  [21, 52],
  [21.01, 52.01],
  [21.02, 52.005],
];
const userId = randomUUID(),
  orderId = randomUUID();
let now = Date.now(),
  fetches = 0,
  sleeps: number[] = [];
function client(
  fetchImpl: typeof fetch = async (_resource, options) => {
    fetches++;
    const body = JSON.parse(String(options?.body));
    const locations = body.locations as Point[];
    const distances = locations.map((a, i) =>
      locations.map((b, j) =>
        i === j ? 0 : Math.round(Math.abs(a[0] - b[0]) * 100000 + i * 3 + j),
      ),
    );
    return Response.json({
      distances,
      durations: distances.map((row) => row.map((value) => value / 3)),
    });
  },
  changes: Partial<ReturnType<typeof loadOrsConfig>> = {},
) {
  return new OrsClient({ ...loadOrsConfig({ ORS_API_KEY: randomUUID() }), ...changes }, redis, {
    fetchImpl,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  });
}
async function delivery(geocodingStatus = 'PENDING', street = 'Testowa 1') {
  const id = randomUUID();
  await db.query(
    'INSERT INTO "DeliveryOrder" ("orderId","userId",status) VALUES ($1,$2,\'CONFIRMED\') ON CONFLICT DO NOTHING',
    [orderId, userId],
  );
  const count = (await db.query('SELECT count(*)::int AS n FROM "Delivery"')).rows[0].n;
  await db.query(
    'INSERT INTO "Delivery" (id,"orderId","userId","deliveryDate",address,"timeWindowFrom","timeWindowTo","geocodingStatus",latitude,longitude) VALUES ($1,$2,$3,$4,$5,\'06:00\',\'10:00\',$6,$7,$8)',
    [
      id,
      orderId,
      userId,
      new Date(Date.parse('2030-01-15') + count * 86400000).toISOString().slice(0, 10),
      JSON.stringify({ street, city: 'Warszawa', postalCode: '00-001' }),
      geocodingStatus,
      geocodingStatus === 'VERIFIED' ? 52.01 : null,
      geocodingStatus === 'VERIFIED' ? 21.01 : null,
    ],
  );
  return id;
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await migrateDelivery(db);
});
beforeEach(async () => {
  await db.query('TRUNCATE "DistanceMatrixCache","Delivery","DeliveryOrder" CASCADE');
  fetches = 0;
  sleeps = [];
  now = Date.now();
});
it('computes known great-circle distances without numeric errors at coincident points or antipodes', () => {
  expect(haversine([0, 0], [1, 0])).toBeCloseTo(111194.9266, 3);
  expect(haversine([0, 0], [180, 0])).toBeCloseTo(20015086.796, 2);
  expect(haversine(points[0], points[0])).toBe(0);
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});
it('uses an ordered seven-day cache and serializes concurrent identical misses to one provider call', async () => {
  const ors = client();
  const results = await Promise.all([getMatrix(db, ors, points), getMatrix(db, ors, points)]);
  expect(fetches).toBe(1);
  expect(results[0]).toEqual(results[1]);
  await getMatrix(db, ors, points);
  expect(fetches).toBe(1);
  const row = (await db.query('SELECT * FROM "DistanceMatrixCache"')).rows[0];
  expect(row.points).toEqual(points);
  expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.99 * 86400000);
  const changed = [points[0], points[2], points[1]];
  const reordered = await getMatrix(db, ors, changed);
  expect(fetches).toBe(2);
  expect(reordered.points).toEqual(changed);
  expect(reordered.distances).not.toEqual(results[0].distances);
});
it('uses Directions GeoJSON, caches geometry, and preserves a labelled direct fallback', async () => {
  let attempts = 0;
  const line = [points[0], points[2], points[1]];
  const ors = client(
    async (resource, options) => {
      attempts++;
      expect(String(resource)).toBe(
        'https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson',
      );
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toEqual({
        coordinates: points,
        instructions: false,
      });
      return Response.json({ features: [{ geometry: { type: 'LineString', coordinates: line } }] });
    },
    { directionsPerMinute: 1 },
  );
  await expect(ors.directions(points)).resolves.toEqual({ source: 'ORS', coordinates: line });
  await expect(ors.directions(points)).resolves.toEqual({ source: 'ORS', coordinates: line });
  await expect(ors.directions([...points].reverse())).resolves.toEqual({
    source: 'DIRECT',
    coordinates: [...points].reverse(),
  });
  expect(attempts).toBe(1);

  const broken = client(async () => Response.json({}, { status: 503 }));
  await expect(broken.directions(points)).resolves.toEqual({
    source: 'DIRECT',
    coordinates: points,
  });
  const mock = client(
    async () => {
      throw new Error('Mock never uses the provider');
    },
    { mock: true },
  );
  await expect(mock.directions(points)).resolves.toEqual({ source: 'MOCK', coordinates: points });
});
it('retries 429/5xx with backoff and preserves the requested metrics, units and lon/lat order', async () => {
  let attempts = 0;
  const ors = client(async (resource, options) => {
    attempts++;
    expect(String(resource)).toBe('https://api.heigit.org/openrouteservice/v2/matrix/driving-car');
    expect(JSON.parse(String(options?.body))).toEqual({
      locations: points,
      metrics: ['distance', 'duration'],
      units: 'm',
    });
    if (attempts < 3) return Response.json({}, { status: attempts === 1 ? 429 : 503 });
    const grid = points.map((_, i) => points.map((__, j) => (i === j ? 0 : 100)));
    return Response.json({ distances: grid, durations: grid });
  });
  expect((await getMatrix(db, ors, points)).source).toBe('ORS');
  expect(attempts).toBe(3);
  expect(sleeps).toEqual(expect.arrayContaining([1000, 2000]));
});
it('falls back with explicit provenance on outage and quota exhaustion, caching approximation for one minute', async () => {
  let attempts = 0;
  const down = client(async () => {
    attempts++;
    return Response.json({}, { status: 503 });
  });
  const result = await getMatrix(db, down, points);
  expect(result.source).toBe('HAVERSINE');
  expect(attempts).toBe(3);
  expect(result.distances[0][1]).toBe(Math.round(haversine(points[0], points[1])));
  const record = (await db.query('SELECT * FROM "DistanceMatrixCache"')).rows[0];
  expect(record.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60000);
  await db.query('TRUNCATE "DistanceMatrixCache"');
  const limited = client(undefined, { matrixDaily: 1 });
  expect((await getMatrix(db, limited, points)).source).toBe('ORS');
  const changed = [points[0], points[2], points[1]];
  expect((await getMatrix(db, limited, changed)).source).toBe('HAVERSINE');
  expect(fetches).toBe(1);
});
it('uses a deterministic offline mock, separates it from real cache, and rejects oversized or invalid inputs', async () => {
  const mock = client(
    async () => {
      throw new Error('Network must not be used');
    },
    { mock: true },
  );
  expect((await getMatrix(db, mock, points)).source).toBe('MOCK');
  expect(await getMatrix(db, mock, points)).toEqual(await getMatrix(db, mock, points));
  expect(fetches).toBe(0);
  const real = client();
  expect((await getMatrix(db, real, points)).source).toBe('ORS');
  expect(fetches).toBe(1);
  await expect(
    getMatrix(
      db,
      real,
      Array.from({ length: 60 }, () => points[0]),
    ),
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(getMatrix(db, real, [[200, 52], points[0]])).rejects.toMatchObject({
    statusCode: 400,
  });
});
it('queues concurrent HTTP requests per endpoint without overlapping provider calls', async () => {
  let active = 0,
    maximum = 0;
  const times: number[] = [];
  const ors = client(async () => {
    active++;
    maximum = Math.max(maximum, active);
    times.push(now);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    return Response.json({
      distances: [
        [0, 100],
        [100, 0],
      ],
      durations: [
        [0, 10],
        [10, 0],
      ],
    });
  });
  await Promise.all([ors.matrix(points.slice(0, 2)), ors.matrix(points.slice(0, 2))]);
  expect(maximum).toBe(1);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(1500);
});
it('keeps depot first and maps rows in the requested delivery ID order; rejects unverified/cancelled stops', async () => {
  const first = await delivery('VERIFIED'),
    second = await delivery('VERIFIED');
  await db.query('UPDATE "Delivery" SET longitude=21.02 WHERE id=$1', [second]);
  const ors = client(undefined, { mock: true });
  const result = await deliveryMatrix(db, ors, [21, 52], [second, first]);
  expect(result.deliveryIds).toEqual([second, first]);
  expect(result.points).toEqual([
    [21, 52],
    [21.02, 52.01],
    [21.01, 52.01],
  ]);
  const pending = await delivery();
  await expect(deliveryMatrix(db, ors, [21, 52], [pending])).rejects.toMatchObject({
    statusCode: 400,
  });
  await db.query('UPDATE "Delivery" SET status=\'CANCELLED\' WHERE id=$1', [first]);
  await expect(deliveryMatrix(db, ors, [21, 52], [first])).rejects.toMatchObject({
    statusCode: 400,
  });
});
const geocodeResult = (confidence = 1, postalcode = '00-001', layer = 'address') => ({
  features: [
    {
      geometry: { type: 'Point', coordinates: [21.012, 52.229] },
      properties: { confidence, postalcode, layer, country_a: 'POL' },
    },
  ],
});
it('geocodes only precise Polish address matches and persists verified coordinates without changing the address snapshot', async () => {
  const id = await delivery();
  const ors = client(async (resource) => {
    const url = new URL(String(resource));
    expect(url.pathname).toBe('/pelias/v1/search');
    expect(url.searchParams.get('layers')).toBe('address');
    expect(url.searchParams.has('api_key')).toBe(false);
    return Response.json(geocodeResult());
  });
  await geocodePending(db, ors);
  const row = (await db.query('SELECT * FROM "Delivery" WHERE id=$1', [id])).rows[0];
  expect(row).toMatchObject({
    geocodingStatus: 'VERIFIED',
    longitude: '21.012000',
    latitude: '52.229000',
    address: { street: 'Testowa 1' },
  });
});
it.each([
  geocodeResult(0.2),
  geocodeResult(1, '99-999'),
  geocodeResult(1, '00-001', 'locality'),
  { features: [] },
])('keeps an ambiguous or missing match out of routing', async (result) => {
  const id = await delivery();
  await geocodePending(
    db,
    client(async () => Response.json(result)),
  );
  expect(
    (
      await db.query('SELECT "geocodingStatus",latitude,longitude FROM "Delivery" WHERE id=$1', [
        id,
      ])
    ).rows[0],
  ).toEqual({ geocodingStatus: 'FAILED', latitude: null, longitude: null });
});
it('retries temporary geocoding outages later and never fabricates coordinates in mock mode', async () => {
  const id = await delivery();
  const before = new Date();
  await geocodePending(
    db,
    client(async () => Response.json({}, { status: 503 })),
    10,
    before,
  );
  const row = (await db.query('SELECT * FROM "Delivery" WHERE id=$1', [id])).rows[0];
  expect(row).toMatchObject({
    geocodingStatus: 'PENDING',
    geocodingFailureCode: 'PROVIDER_UNAVAILABLE',
    latitude: null,
    longitude: null,
  });
  expect(row.geocodingNextAttemptAt.getTime()).toBe(before.getTime() + 300000);
  await geocodePending(
    db,
    client(
      async () => {
        throw new Error('Must remain offline');
      },
      { mock: true },
    ),
  );
  expect(
    (await db.query('SELECT "geocodingStatus" FROM "Delivery" WHERE id=$1', [id])).rows[0]
      .geocodingStatus,
  ).toBe('PENDING');
});
