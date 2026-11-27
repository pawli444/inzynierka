import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { ConflictError, ValidationError } from '@nutriplan/common';
import { routeAlgorithmSchema } from '@nutriplan/contracts';
import { OrsClient, pointSchema, type Point } from './ors-client.ts';
import { deliveryMatrix, getMatrix, matrixKey } from './matrix.ts';
import { NearestNeighborOptimizer } from './nearest-neighbor.ts';
import { TwoOptOptimizer } from './two-opt.ts';
import { appendDeliveryEvent } from './events.ts';
export const routePlanningInput = z
  .object({
    courierId: z.uuid(),
    date: z.iso.date(),
    departureAt: z.iso.datetime({ offset: true }),
    depot: pointSchema,
    deliveryIds: z.array(z.uuid()).min(1),
    algorithm: routeAlgorithmSchema.optional(),
  })
  .strict()
  .refine(
    (value) => new Set(value.deliveryIds).size === value.deliveryIds.length,
    'Repeated delivery',
  )
  .refine(
    (value) => new Date(value.departureAt).toISOString().slice(0, 10) === value.date,
    'Departure date mismatch',
  );
type RouteInput = z.infer<typeof routePlanningInput>;
type RoutePlanningOptions = { correlationId?: string; now?: Date };
type LockedDelivery = {
  id: string;
  status: string;
  geocodingStatus: string;
  date: string;
  longitude: string | null;
  latitude: string | null;
};

async function prepareRoute(db: Pool, ors: OrsClient, raw: RouteInput, stopPoints?: Point[]) {
  const parsed = routePlanningInput.safeParse(raw);
  if (!parsed.success)
    throw new ValidationError(
      'Podaj kuriera, dzień, czas wyjazdu, depot [lon,lat] i różne dostawy.',
    );
  const input = parsed.data;
  const matrix = stopPoints
    ? await getMatrix(db, ors, [input.depot, ...stopPoints])
    : await deliveryMatrix(db, ors, input.depot, input.deliveryIds);
  const stops = input.deliveryIds.map((id, index) => ({ id, point: matrix.points[index + 1] }));
  const algorithm = input.algorithm ?? 'NEAREST_NEIGHBOR';
  const optimizer =
    algorithm === 'NEAREST_NEIGHBOR_2OPT'
      ? new TwoOptOptimizer()
      : new NearestNeighborOptimizer(algorithm === 'NEAREST_NEIGHBOR_MULTI_START');
  const result = optimizer.solve(input.depot, stops, matrix),
    sequence = result.sequence.slice(1, -1);
  let elapsed = 0,
    distance = 0,
    driving = 0,
    previous = 0;
  const visits = sequence.map((point, index) => {
    const legDistanceM = Math.round(matrix.distances[previous][point]),
      legDurationS = Math.round(matrix.durations[previous][point]);
    distance += legDistanceM;
    driving += legDurationS;
    elapsed += legDurationS;
    previous = point;
    const visit = {
      id: randomUUID(),
      deliveryId: stops[point - 1].id,
      sequence: index + 1,
      legDistanceM,
      legDurationS,
      estimatedAt: new Date(Date.parse(input.departureAt) + elapsed * 1000),
    };
    elapsed += 300;
    return visit;
  });
  const returnDistanceM = Math.round(matrix.distances[previous][0]),
    returnDurationS = Math.round(matrix.durations[previous][0]);
  distance += returnDistanceM;
  driving += returnDurationS;
  elapsed += returnDurationS;
  if (
    [distance, driving, elapsed].some((value) => !Number.isSafeInteger(value) || value > 2147483647)
  )
    throw new ValidationError('Metryki trasy przekraczają obsługiwany zakres.');
  return {
    input,
    matrix,
    algorithm,
    distance,
    elapsed,
    driving,
    visits,
    computeTimeMs: Math.ceil(result.computeTimeMs),
    returnDistanceM,
    returnDurationS,
    matrixCacheKey: matrixKey(matrix.points, ors),
    estimatedReturnAt: new Date(Date.parse(input.departureAt) + elapsed * 1000),
  };
}

async function saveRoute(
  connection: PoolClient,
  planned: Awaited<ReturnType<typeof prepareRoute>>,
  deliveries: Map<string, LockedDelivery>,
  correlationId: string,
  now: Date,
) {
  const {
    input,
    matrix,
    algorithm,
    distance,
    elapsed,
    driving,
    visits,
    returnDistanceM,
    returnDurationS,
    computeTimeMs,
    matrixCacheKey,
    estimatedReturnAt,
  } = planned;
  const routeId = randomUUID();
  for (const [index, id] of input.deliveryIds.entries()) {
    const delivery = deliveries.get(id),
      point = matrix.points[index + 1];
    if (
      !delivery ||
      delivery.status !== 'SCHEDULED' ||
      delivery.geocodingStatus !== 'VERIFIED' ||
      delivery.date !== input.date ||
      delivery.longitude === null ||
      delivery.latitude === null ||
      Number(delivery.longitude) !== point[0] ||
      Number(delivery.latitude) !== point[1]
    )
      throw new ConflictError(
        'Stan, data lub współrzędne dostawy zmieniły się. Odśwież listę przed planowaniem.',
      );
  }
  const saved = await connection.query(
    'INSERT INTO "Route" (id,"courierId",date,algorithm,"totalDistanceM","totalDurationS","stopCount","computeTimeMs","depotLat","depotLng","departureAt","estimatedReturnAt","matrixSource","matrixKey","drivingDurationS","serviceDurationS","returnDistanceM","returnDurationS") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT ("courierId",date) DO NOTHING RETURNING *',
    [
      routeId,
      input.courierId,
      input.date,
      algorithm,
      distance,
      elapsed,
      visits.length,
      computeTimeMs,
      input.depot[1],
      input.depot[0],
      new Date(input.departureAt),
      estimatedReturnAt,
      matrix.source,
      matrixCacheKey,
      driving,
      visits.length * 300,
      returnDistanceM,
      returnDurationS,
    ],
  );
  if (!saved.rowCount) throw new ConflictError('Kurier ma już trasę na ten dzień.');
  for (const visit of visits)
    await connection.query(
      'INSERT INTO "RouteStop" (id,"routeId","deliveryId",sequence,"legDistanceM","legDurationS","estimatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        visit.id,
        routeId,
        visit.deliveryId,
        visit.sequence,
        visit.legDistanceM,
        visit.legDurationS,
        visit.estimatedAt,
      ],
    );
  await connection.query('UPDATE "Delivery" SET status=\'ASSIGNED\' WHERE id=ANY($1::uuid[])', [
    input.deliveryIds,
  ]);
  for (const visit of visits)
    await appendDeliveryEvent(
      connection,
      visit.deliveryId,
      'delivery.scheduled',
      { routeId, estimatedAt: visit.estimatedAt.toISOString() },
      correlationId,
      now,
    );
  return { route: saved.rows[0], stops: visits };
}

export async function planNearestNeighborRoutes(
  db: Pool,
  ors: OrsClient,
  plans: {
    input: RouteInput;
    stopPoints?: Point[];
    shiftEndsAt?: Date;
    courierRevision?: number;
  }[],
  { correlationId = randomUUID(), now = new Date() }: RoutePlanningOptions = {},
) {
  const ordered = [...plans].sort((a, b) => a.input.courierId.localeCompare(b.input.courierId));
  const prepared = await Promise.all(
    ordered.map(({ input, stopPoints }) => prepareRoute(db, ors, input, stopPoints)),
  );
  for (const [index, plan] of ordered.entries()) {
    if (plan.shiftEndsAt && prepared[index].estimatedReturnAt > plan.shiftEndsAt)
      throw new ValidationError('Co najmniej jedna trasa przekracza godziny pracy kuriera.');
  }
  const connection = await db.connect();
  try {
    await connection.query('BEGIN');
    for (const { input, courierRevision } of ordered) {
      await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${input.courierId}:${input.date}`,
      ]);
      if (courierRevision !== undefined) {
        const { rows } = await connection.query<{ revision: number }>(
          'SELECT revision FROM "Courier" WHERE "userId"=$1 FOR SHARE',
          [input.courierId],
        );
        if (rows[0]?.revision !== courierRevision)
          throw new ConflictError('Konfiguracja kuriera zmieniła się podczas planowania.');
      }
    }
    const locked = await connection.query<LockedDelivery>(
      'SELECT id,status,"geocodingStatus","scheduledDate"::text AS date,longitude,latitude FROM "Delivery" WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [ordered.flatMap(({ input }) => input.deliveryIds)],
    );
    const deliveries = new Map(locked.rows.map((delivery) => [delivery.id, delivery]));
    const results = [];
    for (const route of prepared)
      results.push(await saveRoute(connection, route, deliveries, correlationId, now));
    await connection.query('COMMIT');
    return results;
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}

export async function planNearestNeighborRoute(
  db: Pool,
  ors: OrsClient,
  raw: RouteInput,
  options?: RoutePlanningOptions,
) {
  const [result] = await planNearestNeighborRoutes(db, ors, [{ input: raw }], options);
  return result;
}
