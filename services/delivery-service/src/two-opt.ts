import { performance } from 'node:perf_hooks';
import type { Point } from './ors-client.ts';
import type { Matrix } from './matrix.ts';
import {
  NearestNeighborOptimizer,
  routeTotals,
  type RouteInputStop,
  type RouteOptimizer,
} from './nearest-neighbor.ts';

export class TwoOptOptimizer implements RouteOptimizer {
  constructor(private readonly budgetMs = 40) {
    if (!Number.isFinite(budgetMs) || budgetMs < 0)
      throw new RangeError('Invalid 2-opt time budget');
  }

  solve(depot: Point, stops: RouteInputStop[], matrix: Matrix) {
    const started = performance.now();
    const deadline = started + this.budgetMs;
    let best: ReturnType<typeof routeTotals> = new NearestNeighborOptimizer().solve(
      depot,
      stops,
      matrix,
    );
    for (;;) {
      let improvement = best;
      let roundedDistance = persistedDistance(best.sequence, matrix);
      for (let left = 1; left < best.sequence.length - 2; left++) {
        for (let right = left + 1; right < best.sequence.length - 1; right++) {
          if (performance.now() >= deadline)
            return { ...improvement, computeTimeMs: performance.now() - started };
          const sequence = [
            ...best.sequence.slice(0, left),
            ...best.sequence.slice(left, right + 1).reverse(),
            ...best.sequence.slice(right + 1),
          ];
          // ORS is directed. Reversing a segment changes every edge inside it.
          const candidate = routeTotals(sequence, matrix);
          if (
            candidate.totalDistance < improvement.totalDistance &&
            Number.isFinite(candidate.totalDuration)
          ) {
            const rounded = persistedDistance(sequence, matrix);
            if (rounded > roundedDistance) continue;
            roundedDistance = rounded;
            improvement = candidate;
          }
        }
      }
      if (improvement === best) return { ...best, computeTimeMs: performance.now() - started };
      best = improvement;
    }
  }
}

function persistedDistance(sequence: number[], matrix: Matrix) {
  let distance = 0;
  for (let i = 1; i < sequence.length; i++)
    distance += Math.round(matrix.distances[sequence[i - 1]][sequence[i]]);
  return distance;
}
