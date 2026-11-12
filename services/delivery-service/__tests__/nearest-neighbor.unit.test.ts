import { NearestNeighborOptimizer } from '../src/nearest-neighbor.ts';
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
it('solves thirty stops within the application acceptance budget', () => {
  const input = fixture(
    Array.from({ length: 31 }, (_, i) =>
      Array.from({ length: 31 }, (__, j) => Math.abs(i - j) * 100),
    ),
  );
  const result = new NearestNeighborOptimizer().solve(input.depot, input.stops, input.matrix);
  expect(result.sequence).toHaveLength(32);
  expect(result.computeTimeMs).toBeLessThan(100);
});
