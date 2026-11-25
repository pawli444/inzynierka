import type { Pool } from 'pg';
import { ForbiddenError, NotFoundError } from '@nutriplan/common';
import { routeAlgorithmSchema, type RouteMapData } from '@nutriplan/contracts';
import { deliveryMatrix } from './matrix.ts';
import { NearestNeighborOptimizer } from './nearest-neighbor.ts';
import { OrsClient, pointSchema, type Point } from './ors-client.ts';
import { TwoOptOptimizer } from './two-opt.ts';

export async function savedRouteMap(
  db: Pool,
  ors: OrsClient,
  routeId: string,
  userId: string,
  admin: boolean,
): Promise<RouteMapData> {
  const { rows } = await db.query(
    `SELECT r."courierId",r."depotLat",r."depotLng",r.algorithm,r."totalDistanceM",
            r."drivingDurationS",s.sequence,s."estimatedAt",d.longitude,d.latitude,d.status,
            concat_ws(', ',d.address->>'street',d.address->>'city') AS address
       FROM "Route" r LEFT JOIN "RouteStop" s ON s."routeId"=r.id
       LEFT JOIN "Delivery" d ON d.id=s."deliveryId" WHERE r.id=$1 ORDER BY s.sequence`,
    [routeId],
  );
  const route = rows[0];
  if (!route) throw new NotFoundError('Trasa nie istnieje');
  if (!admin && route.courierId !== userId) throw new ForbiddenError();
  const depot: Point = [Number(route.depotLng), Number(route.depotLat)];
  const stops = rows
    .filter((row) => row.sequence !== null && row.longitude !== null && row.latitude !== null)
    .map((row) => ({
      sequence: row.sequence,
      point: pointSchema.parse([Number(row.longitude), Number(row.latitude)]),
      address: row.address,
      estimatedAt: row.estimatedAt?.toISOString() ?? null,
      status: row.status,
    }));
  const waypoints = [depot, ...stops.map((stop) => stop.point), depot];
  const geometry = await ors.directions(waypoints);
  return {
    depot,
    stops,
    paths: [
      {
        algorithm: routeAlgorithmSchema.parse(route.algorithm),
        distanceM: route.totalDistanceM,
        drivingTimeS: route.drivingDurationS ?? 0,
        ...geometry,
      },
    ],
  };
}

export async function compareRoutesOnMap(
  db: Pool,
  ors: OrsClient,
  depot: Point,
  deliveries: { id: string; address: string }[],
): Promise<RouteMapData> {
  const ids = deliveries.map(({ id }) => id);
  const matrix = await deliveryMatrix(db, ors, depot, ids);
  const stops = ids.map((id, i) => ({ id, point: matrix.points[i + 1] }));
  const base = new NearestNeighborOptimizer().solve(depot, stops, matrix);
  const improved = new TwoOptOptimizer().solve(depot, stops, matrix);
  const basePoints = base.sequence.map((index) => matrix.points[index]);
  const unchanged = base.sequence.every((index, position) => index === improved.sequence[position]);
  const baseGeometry = ors.directions(basePoints);
  const [nn, opt] = await Promise.all([
    baseGeometry,
    unchanged
      ? baseGeometry
      : ors.directions(improved.sequence.map((index) => matrix.points[index])),
  ]);
  return {
    depot,
    stops: base.sequence.slice(1, -1).map((index, i) => ({
      sequence: i + 1,
      point: matrix.points[index],
      address: deliveries[index - 1].address,
      estimatedAt: null,
      status: 'SCHEDULED',
    })),
    paths: [
      {
        algorithm: 'NEAREST_NEIGHBOR',
        distanceM: base.totalDistance,
        drivingTimeS: base.totalDuration,
        ...nn,
      },
      {
        algorithm: 'NEAREST_NEIGHBOR_2OPT',
        distanceM: improved.totalDistance,
        drivingTimeS: improved.totalDuration,
        ...opt,
      },
    ],
  };
}
