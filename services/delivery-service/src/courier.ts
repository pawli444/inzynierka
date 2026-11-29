import type { Pool, PoolClient } from 'pg';
import { ConflictError, ForbiddenError, NotFoundError } from '@nutriplan/common';
import { appendDeliveryEvent } from './events.ts';
export async function routeView(db: Pool, id: string, courierId: string, admin = false) {
  const connection = await db.connect();
  try {
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const route = (
      await connection.query(
        'SELECT id,"courierId",date::text,algorithm,status,"totalDistanceM","totalDurationS","drivingDurationS","serviceDurationS","delaySeconds","stopCount","departureAt","estimatedReturnAt","startedAt","completedAt","matrixSource" FROM "Route" WHERE id=$1',
        [id],
      )
    ).rows[0];
    if (!route) throw new NotFoundError('Trasa nie istnieje');
    if (!admin && route.courierId !== courierId) throw new ForbiddenError();
    const stops = (
      await connection.query(
        `SELECT s.id,s.sequence,s."deliveryId",s."estimatedAt",s."completedAt",s."legDistanceM",s."legDurationS",d.status,d."orderId",d."scheduledDate"::text AS "deliveryDate",d.address->>'street' AS street,d.address->>'city' AS city,d.address->>'postalCode' AS "postalCode",d."timeWindowFrom",d."timeWindowTo",d."timeWindowZone" FROM "RouteStop" s JOIN "Delivery" d ON d.id=s."deliveryId" WHERE s."routeId"=$1 ORDER BY s.sequence`,
        [id],
      )
    ).rows;
    await connection.query('COMMIT');
    return { route, stops };
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}

async function ownedRoute(
  tx: PoolClient,
  id: string,
  courierId: string,
  now: Date,
  enforceToday = true,
) {
  const route = (
    await tx.query('SELECT *,date::text AS "dateText" FROM "Route" WHERE id=$1 FOR UPDATE', [id])
  ).rows[0];
  if (!route) throw new NotFoundError('Trasa nie istnieje');
  if (route.courierId !== courierId) throw new ForbiddenError();
  if (enforceToday && route.dateText !== now.toISOString().slice(0, 10))
    throw new ConflictError('Możesz realizować wyłącznie dzisiejszą trasę (UTC).');
  return route;
}
async function updateRemainingEta(
  tx: PoolClient,
  routeId: string,
  from: Date,
  startedAt: Date,
  returnDurationS: number,
) {
  const stops = (
    await tx.query(
      'SELECT s.id,s."legDurationS" FROM "RouteStop" s JOIN "Delivery" d ON d.id=s."deliveryId" WHERE s."routeId"=$1 AND s."completedAt" IS NULL AND d.status<>\'CANCELLED\' ORDER BY s.sequence',
      [routeId],
    )
  ).rows;
  let time = from.getTime();
  for (const stop of stops) {
    time += stop.legDurationS * 1000;
    await tx.query('UPDATE "RouteStop" SET "estimatedAt"=$2 WHERE id=$1', [
      stop.id,
      new Date(time),
    ]);
    time += 300000;
  }
  const estimatedReturnAt = new Date(time + returnDurationS * 1000);
  await tx.query(
    'UPDATE "Route" SET "estimatedReturnAt"=$2,"totalDurationS"=GREATEST("drivingDurationS"+"serviceDurationS",CEIL(EXTRACT(EPOCH FROM ($2::timestamptz-$3::timestamptz)))::int),"delaySeconds"=GREATEST(0,CEIL(EXTRACT(EPOCH FROM ($2::timestamptz-$3::timestamptz)))::int-"drivingDurationS"-"serviceDurationS") WHERE id=$1',
    [routeId, estimatedReturnAt, startedAt],
  );
  return stops.length;
}
export async function startRoute(db: Pool, id: string, courierId: string, now: Date) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const route = await ownedRoute(tx, id, courierId, now);
    if (route.status === 'COMPLETED') throw new ConflictError('Trasa jest zakończona');
    if (route.status === 'PLANNED') {
      await tx.query('UPDATE "Route" SET status=\'IN_PROGRESS\',"startedAt"=$2 WHERE id=$1', [
        id,
        now,
      ]);
      const changed = await tx.query(
        'UPDATE "Delivery" SET status=\'IN_TRANSIT\' WHERE id IN (SELECT "deliveryId" FROM "RouteStop" WHERE "routeId"=$1) AND status=\'ASSIGNED\'',
        [id],
      );
      if (!changed.rowCount) throw new ConflictError('Trasa nie ma dostaw gotowych do rozpoczęcia');
      await updateRemainingEta(tx, id, now, now, route.returnDurationS);
    }
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
  return routeView(db, id, courierId);
}
export async function completeStop(
  db: Pool,
  routeId: string,
  stopId: string,
  courierId: string,
  correlationId: string,
  now: Date,
) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const route = await ownedRoute(tx, routeId, courierId, now, false);
    const stop = (
      await tx.query(
        'SELECT s.*,d.status FROM "RouteStop" s JOIN "Delivery" d ON d.id=s."deliveryId" WHERE s.id=$1 AND s."routeId"=$2 FOR UPDATE OF s,d',
        [stopId, routeId],
      )
    ).rows[0];
    if (!stop) throw new NotFoundError('Przystanek nie należy do trasy');
    if (!stop.completedAt) {
      if (route.dateText !== now.toISOString().slice(0, 10))
        throw new ConflictError('Możesz realizować wyłącznie dzisiejszą trasę (UTC).');
      if (route.status !== 'IN_PROGRESS' || stop.status !== 'IN_TRANSIT')
        throw new ConflictError('Rozpocznij trasę przed potwierdzeniem dostawy');
      if (
        (
          await tx.query(
            'SELECT 1 FROM "RouteStop" s JOIN "Delivery" d ON d.id=s."deliveryId" WHERE s."routeId"=$1 AND s.sequence<$2 AND s."completedAt" IS NULL AND d.status<>\'CANCELLED\' LIMIT 1',
            [routeId, stop.sequence],
          )
        ).rowCount
      )
        throw new ConflictError('Zakończ wcześniejszy przystanek');
      await tx.query('UPDATE "RouteStop" SET "completedAt"=$2 WHERE id=$1', [stopId, now]);
      await tx.query('UPDATE "Delivery" SET status=\'DELIVERED\',"deliveredAt"=$2 WHERE id=$1', [
        stop.deliveryId,
        now,
      ]);
      await appendDeliveryEvent(
        tx,
        stop.deliveryId,
        'delivery.completed',
        { routeId, deliveredAt: now.toISOString() },
        correlationId,
        now,
      );
      const base = new Date(Math.max(now.getTime(), new Date(stop.estimatedAt).getTime() + 300000));
      const remaining = await updateRemainingEta(
        tx,
        routeId,
        base,
        new Date(route.startedAt),
        route.returnDurationS,
      );
      if (!remaining)
        await tx.query('UPDATE "Route" SET status=\'COMPLETED\',"completedAt"=$2 WHERE id=$1', [
          routeId,
          now,
        ]);
    }
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
  return routeView(db, routeId, courierId);
}
