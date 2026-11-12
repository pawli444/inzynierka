import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ValidationError } from '@nutriplan/common';
import { OrsClient, pointSchema, type Point } from './ors-client.ts';
export interface Matrix {
  points: Point[];
  distances: number[][];
  durations: number[][];
  source: 'ORS' | 'HAVERSINE' | 'MOCK';
}
export function haversine(a: Point, b: Point) {
  const rad = (v: number) => (v * Math.PI) / 180,
    lat = rad(b[1] - a[1]),
    lon = rad(b[0] - a[0]);
  const h =
    Math.sin(lat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(lon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));
}
function approximate(points: Point[], speed: number, mock: boolean): Matrix {
  const distances = points.map((a) =>
    points.map((b) => Math.round(haversine(a, b) * (mock ? 1.3 : 1))),
  );
  return {
    points,
    distances,
    durations: distances.map((row) => row.map((distance) => Math.round(distance / (speed / 3.6)))),
    source: mock ? 'MOCK' : 'HAVERSINE',
  };
}
function decode(raw: unknown, n: number) {
  const grid = z.array(z.array(z.number().finite().nonnegative()).length(n)).length(n);
  return z
    .object({
      points: z.array(pointSchema).length(n),
      distances: grid,
      durations: grid,
      source: z.enum(['ORS', 'HAVERSINE', 'MOCK']),
    })
    .parse(raw);
}
export function matrixKey(points: Point[], client: OrsClient) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        points,
        profile: 'driving-car',
        metrics: ['distance', 'duration'],
        provider: client.config.matrixUrl,
        mock: client.config.mock,
        speed: client.config.fallbackSpeedKmh,
        version: 1,
      }),
    )
    .digest('hex');
}
export async function getMatrix(
  db: Pool,
  client: OrsClient,
  input: Point[],
  now = new Date(),
): Promise<Matrix> {
  const parsed = z.array(pointSchema).min(2).safeParse(input);
  if (!parsed.success)
    throw new ValidationError('Podaj depot i co najmniej jeden poprawny punkt [lon,lat].');
  const points = parsed.data;
  if (points.length ** 2 > client.config.maxPairs)
    throw new ValidationError(
      `Za dużo lokalizacji: limit macierzy to ${Math.floor(Math.sqrt(client.config.maxPairs))} punktów razem z depotem. Podziel dostawy na mniejsze grupy.`,
    );
  const key = matrixKey(points, client),
    lock = await db.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    const cached = (
      await lock.query(
        'SELECT points,matrix FROM "DistanceMatrixCache" WHERE "cacheKey"=$1 AND "expiresAt">$2',
        [key, now],
      )
    ).rows[0];
    if (cached && JSON.stringify(cached.points) === JSON.stringify(points)) {
      try {
        const result = decode(cached.matrix, points.length);
        if (JSON.stringify(result.points) === JSON.stringify(points)) {
          await lock.query('COMMIT');
          return result;
        }
      } catch {
        /* Invalid cache is rebuilt. */
      }
    }
    let result: Matrix;
    if (client.config.mock) result = approximate(points, client.config.fallbackSpeedKmh, true);
    else
      try {
        const remote = await client.matrix(points);
        result = { points, ...remote, source: 'ORS' };
      } catch {
        result = approximate(points, client.config.fallbackSpeedKmh, false);
      }
    const expiresAt = new Date(
      now.getTime() + (result.source === 'HAVERSINE' ? 60000 : 7 * 86400000),
    );
    await lock.query(
      'INSERT INTO "DistanceMatrixCache" (id,"cacheKey",points,matrix,"expiresAt") VALUES ($1,$2,$3,$4,$5) ON CONFLICT ("cacheKey") DO UPDATE SET points=EXCLUDED.points,matrix=EXCLUDED.matrix,"createdAt"=CURRENT_TIMESTAMP,"expiresAt"=EXCLUDED."expiresAt"',
      [randomUUID(), key, JSON.stringify(points), JSON.stringify(result), expiresAt],
    );
    await lock.query('COMMIT');
    return result;
  } catch (error) {
    await lock.query('ROLLBACK');
    throw error;
  } finally {
    lock.release();
  }
}
export async function deliveryMatrix(db: Pool, client: OrsClient, depot: Point, ids: string[]) {
  if (!z.array(z.uuid()).min(1).safeParse(ids).success || new Set(ids).size !== ids.length)
    throw new ValidationError('Podaj różne identyfikatory dostaw.');
  if ((ids.length + 1) ** 2 > client.config.maxPairs)
    throw new ValidationError('Za dużo dostaw dla jednej macierzy z depotem.');
  const rows = (
    await db.query(
      'SELECT id,latitude,longitude,"geocodingStatus",status FROM "Delivery" WHERE id=ANY($1::uuid[])',
      [ids],
    )
  ).rows;
  const ordered = ids.map((id) => rows.find((row) => row.id === id));
  if (
    ordered.some(
      (row) =>
        !row ||
        row.geocodingStatus !== 'VERIFIED' ||
        row.latitude === null ||
        row.longitude === null ||
        row.status !== 'SCHEDULED',
    )
  )
    throw new ValidationError(
      'Do trasy mogą trafić tylko zaplanowane dostawy ze zweryfikowanymi współrzędnymi.',
    );
  const points: Point[] = [
    depot,
    ...ordered.map((row) => [Number(row.longitude), Number(row.latitude)] as Point),
  ];
  return { deliveryIds: ids, ...(await getMatrix(db, client, points)) };
}
