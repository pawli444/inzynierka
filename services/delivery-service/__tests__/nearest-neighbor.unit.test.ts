import { NearestNeighborOptimizer } from '../src/nearest-neighbor.ts';
import { TwoOptOptimizer } from '../src/two-opt.ts';
import type { Matrix } from '../src/matrix.ts';
import type { Point } from '../src/ors-client.ts';
function fixture(distances: number[][]): {
  depot: Point;
  stops: { id: string; point: Point }[];
  matrix: Matrix;
} {
  const points: Point[] = distances.map((_, index) => [21 + index / 1000, 52]);
  return {
    depot: points[0],
    stops: points.slice(1).map((point, index) => ({ id: `stop-${index + 1}`, point })),
    matrix: {
      points,
      distances,
      durations: distances.map((row) => row.map((value) => value * 2)),
      source: 'MOCK',
    },
  };
}
it('matches the hand-calculated five-point route and distinguishes heuristic cost from exact optimum', () => {
  const input = fixture([
    [0, 2, 9, 10, 7],
    [2, 0, 6, 4, 3],
    [9, 6, 0, 8, 5],
    [10, 4, 8, 0, 6],
    [7, 3, 5, 6, 0],
  ]);
  const solution = new NearestNeighborOptimizer().solve(input.depot, input.stops, input.matrix);
  expect(solution.sequence).toEqual([0, 1, 4, 2, 3, 0]);
  expect(solution.totalDistance).toBe(28);
  expect(solution.totalDuration).toBe(56);
  const permutations = (values: number[]): number[][] =>
    values.length
      ? values.flatMap((value, index) =>
          permutations(values.filter((_, i) => i !== index)).map((rest) => [value, ...rest]),
        )
      : [[]];
  const optimum = Math.min(
    ...permutations([1, 2, 3, 4]).map((route) => {
      const sequence = [0, ...route, 0];
      return sequence
        .slice(1)
        .reduce((sum, point, index) => sum + input.matrix.distances[sequence[index]][point], 0);
    }),
  );
  expect(optimum).toBe(26);
  expect(solution.totalDistance).toBeGreaterThanOrEqual(optimum);
});
it('visits each stop once and includes both directed depot legs on deterministic varied instances', () => {
  let seed = 42;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed;
  };
  for (let trial = 0; trial < 100; trial++) {
    const n = 2 + (random() % 30),
      input = fixture(
        Array.from({ length: n }, (_, i) =>
          Array.from({ length: n }, (__, j) => (i === j ? 0 : 1 + (random() % 1000))),
        ),
      );
    const solution = new NearestNeighborOptimizer().solve(input.depot, input.stops, input.matrix);
    expect(solution.sequence[0]).toBe(0);
    expect(solution.sequence.at(-1)).toBe(0);
    expect(solution.sequence.slice(1, -1).sort((a, b) => a - b)).toEqual(
      Array.from({ length: n - 1 }, (_, i) => i + 1),
    );
    const independentlySummed = solution.sequence
      .slice(1)
      .reduce(
        (sum, point, index) => sum + input.matrix.distances[solution.sequence[index]][point],
        0,
      );
    expect(solution.totalDistance).toBe(independentlySummed);
    expect(solution.totalDuration).toBe(independentlySummed * 2);
  }
});
it('breaks equal-distance ties by input order and handles an empty circuit', () => {
  const input = fixture([
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 0],
  ]);
  expect(
    new NearestNeighborOptimizer().solve(input.depot, input.stops, input.matrix).sequence,
  ).toEqual([0, 1, 2, 0]);
  const empty = fixture([[0]]);
  expect(
    new NearestNeighborOptimizer().solve(empty.depot, empty.stops, empty.matrix),
  ).toMatchObject({ sequence: [0, 0], totalDistance: 0, totalDuration: 0 });
});
it('tries a forced first stop while keeping depot legs in their original direction', () => {
  const { depot, stops, matrix } = fixture([
    [0, 1, 2, 9],
    [9, 0, 1, 1],
    [9, 1, 0, 9],
    [1, 20, 20, 0],
  ]);
  expect(new NearestNeighborOptimizer().solve(depot, stops, matrix)).toMatchObject({
    sequence: [0, 1, 2, 3, 0],
    totalDistance: 12,
  });
  expect(new NearestNeighborOptimizer(true).solve(depot, stops, matrix)).toMatchObject({
    sequence: [0, 2, 1, 3, 0],
    totalDistance: 5,
    totalDuration: 10,
  });
});
it('rejects mismatched point order, duplicate IDs and invalid matrix weights', () => {
  const input = fixture([
      [0, 1, 2],
      [1, 0, 2],
      [2, 2, 0],
    ]),
    optimizer = new NearestNeighborOptimizer();
  expect(() => optimizer.solve(input.depot, [...input.stops].reverse(), input.matrix)).toThrow(
    'mapping',
  );
  expect(() =>
    optimizer.solve(
      input.depot,
      input.stops.map((stop) => ({ ...stop, id: 'duplicate' })),
      input.matrix,
    ),
  ).toThrow('unique');
  input.matrix.distances[0][1] = NaN;
  expect(() => optimizer.solve(input.depot, input.stops, input.matrix)).toThrow('matrix');
});
it.each([false, true])('solves thirty stops within 100 ms (multi-start=%s)', (multiStart) => {
  const input = fixture(
    Array.from({ length: 31 }, (_, i) =>
      Array.from({ length: 31 }, (__, j) => Math.abs(i - j) * 100),
    ),
  );
  const result = new NearestNeighborOptimizer(multiStart).solve(
    input.depot,
    input.stops,
    input.matrix,
  );
  expect(result.sequence).toHaveLength(32);
  expect(result.computeTimeMs).toBeLessThan(100);
});

it('2-opt improves the hand-calculated tour and can return the initial tour at its deadline', () => {
  const { depot, stops, matrix } = fixture([
    [0, 2, 9, 10, 7],
    [2, 0, 6, 4, 3],
    [9, 6, 0, 8, 5],
    [10, 4, 8, 0, 6],
    [7, 3, 5, 6, 0],
  ]);
  expect(new TwoOptOptimizer().solve(depot, stops, matrix)).toMatchObject({
    sequence: [0, 1, 3, 2, 4, 0],
    totalDistance: 26,
    totalDuration: 52,
  });
  expect(new TwoOptOptimizer(0).solve(depot, stops, matrix)).toMatchObject({
    sequence: [0, 1, 4, 2, 3, 0],
    totalDistance: 28,
  });
});

it('2-opt charges reversed internal edges on a directed matrix', () => {
  const { depot, stops, matrix } = fixture([
    [0, 1, 3, 100],
    [10, 0, 1, 2],
    [10, 500, 0, 20],
    [1, 100, 100, 0],
  ]);
  expect(new TwoOptOptimizer().solve(depot, stops, matrix)).toMatchObject({
    sequence: [0, 1, 2, 3, 0],
    totalDistance: 23,
    totalDuration: 46,
  });
});

it('2-opt never worsens nearest neighbor on 200 deterministic directed instances', () => {
  let seed = 55072;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let trial = 0; trial < 200; trial++) {
    const size = 2 + (random() % 25);
    const { depot, stops, matrix } = fixture(
      Array.from({ length: size }, (_, i) =>
        Array.from({ length: size }, (__, j) => (i === j ? 0 : (random() % 1000) / 10)),
      ),
    );
    const initial = new NearestNeighborOptimizer().solve(depot, stops, matrix);
    const improved = new TwoOptOptimizer().solve(depot, stops, matrix);
    const sum = (sequence: number[], round = false) =>
      sequence.slice(1).reduce((total, point, i) => {
        const edge = matrix.distances[sequence[i]][point];
        return total + (round ? Math.round(edge) : edge);
      }, 0);
    expect(improved.sequence[0]).toBe(0);
    expect(improved.sequence.at(-1)).toBe(0);
    expect(improved.sequence.slice(1, -1).sort((a, b) => a - b)).toEqual(
      Array.from({ length: size - 1 }, (_, index) => index + 1),
    );
    expect(improved.totalDistance).toBe(sum(improved.sequence));
    expect(improved.totalDistance).toBeLessThanOrEqual(initial.totalDistance);
    expect(sum(improved.sequence, true)).toBeLessThanOrEqual(sum(initial.sequence, true));
  }
});
