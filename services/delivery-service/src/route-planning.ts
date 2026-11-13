import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ConflictError, ValidationError } from '@nutriplan/common';
import { OrsClient, pointSchema } from './ors-client.ts';
import { deliveryMatrix, matrixKey } from './matrix.ts';
import { NearestNeighborOptimizer } from './nearest-neighbor.ts';
import { appendDeliveryEvent } from './events.ts';
export const routePlanningInput = z
  .object({
    courierId: z.uuid(),
    date: z.iso.date(),
    departureAt: z.iso.datetime({ offset: true }),
    depot: pointSchema,
    deliveryIds: z.array(z.uuid()).min(1),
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
export async function planNearestNeighborRoute(
  db: Pool,
  ors: OrsClient,
  raw: z.infer<typeof routePlanningInput>,
  { correlationId = randomUUID(), now = new Date() }: { correlationId?: string; now?: Date } = {},
) {
  const parsed = routePlanningInput.safeParse(raw);
  if (!parsed.success)
    throw new ValidationError(
      'Podaj kuriera, dzień, czas wyjazdu, depot [lon,lat] i różne dostawy.',
    );
  const input = parsed.data,
    matrix = await deliveryMatrix(db, ors, input.depot, input.deliveryIds);
  const stops = input.deliveryIds.map((id, index) => ({ id, point: matrix.points[index + 1] }));
  const result = new NearestNeighborOptimizer().solve(input.depot, stops, matrix),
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
  const routeId = randomUUID(),
    connection = await db.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${input.courierId}:${input.date}`,
    ]);
    const deliveries = (
      await connection.query(
        'SELECT id,status,"geocodingStatus","deliveryDate"::text AS date,longitude,latitude FROM "Delivery" WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [input.deliveryIds],
      )
    ).rows;
    for (const [index, id] of input.deliveryIds.entries()) {
      const delivery = deliveries.find((value) => value.id === id),
        point = matrix.points[index + 1];
      if (
        !delivery ||
        delivery.status !== 'SCHEDULED' ||
        delivery.geocodingStatus !== 'VERIFIED' ||
        delivery.date !== input.date ||
        Number(delivery.longitude) !== point[0] ||
        Number(delivery.latitude) !== point[1]
      )
        throw new ConflictError(
          'Stan, data lub współrzędne dostawy zmieniły się. Odśwież listę przed planowaniem.',
        );
    }
    const saved = await connection.query(
      'INSERT INTO "Route" (id,"courierId",date,algorithm,"totalDistanceM","totalDurationS","stopCount","computeTimeMs","depotLat","depotLng","departureAt","estimatedReturnAt","matrixSource","matrixKey","drivingDurationS","serviceDurationS","returnDistanceM","returnDurationS") VALUES ($1,$2,$3,\'NEAREST_NEIGHBOR\',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT ("courierId",date) DO NOTHING RETURNING *',
      [
        routeId,
        input.courierId,
        input.date,
        distance,
        elapsed,
        visits.length,
        Math.ceil(result.computeTimeMs),
        input.depot[1],
        input.depot[0],
        new Date(input.departureAt),
        new Date(Date.parse(input.departureAt) + elapsed * 1000),
        matrix.source,
        matrixKey(matrix.points, ors),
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
    await connection.query('COMMIT');
    return { route: saved.rows[0], stops: visits };
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
