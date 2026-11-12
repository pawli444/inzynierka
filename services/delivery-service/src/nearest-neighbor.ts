import { performance } from 'node:perf_hooks';
import { pointSchema, type Point } from './ors-client.ts';
import type { Matrix } from './matrix.ts';
export interface RouteInputStop {
  id: string;
  point: Point;
}
export interface RouteSolution {
  sequence: number[];
  totalDistance: number;
  totalDuration: number;
  computeTimeMs: number;
}
export interface RouteOptimizer {
  solve(depot: Point, stops: RouteInputStop[], matrix: Matrix): RouteSolution;
}
export class NearestNeighborOptimizer implements RouteOptimizer {
  solve(depot: Point, stops: RouteInputStop[], matrix: Matrix): RouteSolution {
    const started = performance.now(),
      points = [depot, ...stops.map((stop) => stop.point)],
      n = points.length;
    if (new Set(stops.map((stop) => stop.id)).size !== stops.length)
      throw new RangeError('Stops must have unique IDs');
    for (const point of points) pointSchema.parse(point);
    if (
      JSON.stringify(points) !== JSON.stringify(matrix.points) ||
      matrix.distances.length !== n ||
      matrix.durations.length !== n
    )
      throw new RangeError('Matrix mapping mismatch');
    for (const grid of [matrix.distances, matrix.durations])
      for (const [index, row] of grid.entries())
        if (
          row.length !== n ||
          row.some((value) => !Number.isFinite(value) || value < 0) ||
          row[index] !== 0
        )
          throw new RangeError('Invalid route matrix');
    const pending = new Set(Array.from({ length: stops.length }, (_, index) => index + 1));
    const sequence = [0];
    let current = 0,
      totalDistance = 0,
      totalDuration = 0;
    while (pending.size) {
      let chosen = -1,
        nearest = Infinity;
      for (const candidate of pending) {
        const distance = matrix.distances[current][candidate];
        if (distance < nearest) {
          nearest = distance;
          chosen = candidate;
        }
      }
      if (chosen < 0) throw new RangeError('No reachable stop');
      totalDistance += matrix.distances[current][chosen];
      totalDuration += matrix.durations[current][chosen];
      sequence.push(chosen);
      pending.delete(chosen);
      current = chosen;
    }
    totalDistance += matrix.distances[current][0];
    totalDuration += matrix.durations[current][0];
    sequence.push(0);
    if (!Number.isFinite(totalDistance) || !Number.isFinite(totalDuration))
      throw new RangeError('Route totals overflow');
    return { sequence, totalDistance, totalDuration, computeTimeMs: performance.now() - started };
  }
}
