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
function validateMatrix(depot: Point, stops: RouteInputStop[], matrix: Matrix) {
  const points = [depot, ...stops.map((stop) => stop.point)];
  if (new Set(stops.map((stop) => stop.id)).size !== stops.length)
    throw new RangeError('Stops must have unique IDs');
  for (const point of points) pointSchema.parse(point);
  if (
    JSON.stringify(points) !== JSON.stringify(matrix.points) ||
    matrix.distances.length !== points.length ||
    matrix.durations.length !== points.length
  )
    throw new RangeError('Matrix mapping mismatch');
  for (const grid of [matrix.distances, matrix.durations])
    for (const [index, row] of grid.entries())
      if (
        row.length !== points.length ||
        row.some((value) => !Number.isFinite(value) || value < 0) ||
        row[index] !== 0
      )
        throw new RangeError('Invalid route matrix');
}

function greedyCircuit(matrix: Matrix, firstStop?: number) {
  const pending = new Set(
    Array.from({ length: matrix.points.length - 1 }, (_, index) => index + 1),
  );
  const sequence = [0];
  let current = 0;
  if (firstStop !== undefined) {
    sequence.push(firstStop);
    pending.delete(firstStop);
    current = firstStop;
  }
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
    sequence.push(chosen);
    pending.delete(chosen);
    current = chosen;
  }
  sequence.push(0);
  return sequence;
}

export function routeTotals(sequence: number[], matrix: Matrix) {
  let totalDistance = 0,
    totalDuration = 0;
  for (let i = 1; i < sequence.length; i++) {
    totalDistance += matrix.distances[sequence[i - 1]][sequence[i]];
    totalDuration += matrix.durations[sequence[i - 1]][sequence[i]];
  }
  return { sequence, totalDistance, totalDuration };
}

export class NearestNeighborOptimizer implements RouteOptimizer {
  constructor(private readonly multiStart = false) {}

  solve(depot: Point, stops: RouteInputStop[], matrix: Matrix): RouteSolution {
    const started = performance.now();
    validateMatrix(depot, stops, matrix);
    let best = routeTotals(greedyCircuit(matrix), matrix);
    const defaultStart = best.sequence[1];
    if (this.multiStart)
      for (let firstStop = 1; firstStop <= stops.length; firstStop++) {
        if (firstStop === defaultStart) continue;
        const candidate = routeTotals(greedyCircuit(matrix, firstStop), matrix);
        if (
          candidate.totalDistance < best.totalDistance ||
          (candidate.totalDistance === best.totalDistance &&
            candidate.totalDuration < best.totalDuration)
        )
          best = candidate;
      }
    if (!Number.isFinite(best.totalDistance) || !Number.isFinite(best.totalDuration))
      throw new RangeError('Route totals overflow');
    return { ...best, computeTimeMs: performance.now() - started };
  }
}
