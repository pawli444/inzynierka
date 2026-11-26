import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {
  NearestNeighborOptimizer,
  type RouteSolution,
} from '../services/delivery-service/src/nearest-neighbor.ts';
import { TwoOptOptimizer } from '../services/delivery-service/src/two-opt.ts';
import type { Matrix } from '../services/delivery-service/src/matrix.ts';
import type { Point } from '../services/delivery-service/src/ors-client.ts';

const seed = 'i088-grid-v1';
const size = 11;
const depotIndex = Math.floor((size * size) / 2);
const stopsBySize = [5, 10, 20, 30, 50];
const instancesPerSize = 20;
const repeats = 9;
const budgetMs = 40;
const nn = new NearestNeighborOptimizer();
const twoOpt = new TwoOptOptimizer(budgetMs);

function random(label: string) {
  let state = createHash('sha256')
    .update(seed + ':' + label)
    .digest()
    .readUInt32LE();
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Shortest distance on a reproducible street grid, with time for the same path. */
function streetNetwork() {
  const n = size * size;
  const points: Point[] = Array.from({ length: n }, (_, i) => [
    20.98 + (i % size) * 0.004,
    52.2 + Math.floor(i / size) * 0.0025,
  ]);
  const distances = points.map((_, a) => points.map((_, b) => (a === b ? 0 : Infinity)));
  const durations = distances.map((row) => [...row]);
  const rng = random('streets');
  const add = (a: number, b: number) => {
    const meters = 265 + Math.round(rng() * 55);
    const speed = 25 + Math.round(rng() * 20);
    distances[a][b] = meters;
    durations[a][b] = Math.round(meters / (speed / 3.6));
  };
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const node = row * size + col;
      if (col < size - 1) {
        add(node, node + 1);
        add(node + 1, node);
      }
      if (row < size - 1) {
        if (col === 0 || col === size - 1 || col % 2 === 1) add(node, node + size);
        if (col === 0 || col === size - 1 || col % 2 === 0) add(node + size, node);
      }
    }
  for (let via = 0; via < n; via++)
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++) {
        const meters = distances[a][via] + distances[via][b];
        const seconds = durations[a][via] + durations[via][b];
        if (meters < distances[a][b] || (meters === distances[a][b] && seconds < durations[a][b])) {
          distances[a][b] = meters;
          durations[a][b] = seconds;
        }
      }
  assert(distances.every((row) => row.every(Number.isFinite)));
  return { points, distances, durations };
}

function instance(network: ReturnType<typeof streetNetwork>, stops: number, run: number) {
  const candidates = network.points.map((_, i) => i).filter((i) => i !== depotIndex);
  const rng = random(`${stops}:${run}`);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const indices = [depotIndex, ...candidates.slice(0, stops)];
  const matrix: Matrix = {
    points: indices.map((i) => network.points[i]),
    distances: indices.map((a) => indices.map((b) => network.distances[a][b])),
    durations: indices.map((a) => indices.map((b) => network.durations[a][b])),
    source: 'MOCK',
  };
  return {
    matrix,
    depot: matrix.points[0],
    stops: indices.slice(1).map((n) => ({ id: String(n), point: network.points[n] })),
  };
}

function validate(route: RouteSolution, n: number, matrix: Matrix) {
  assert.equal(route.sequence[0], 0);
  assert.equal(route.sequence.at(-1), 0);
  assert.deepEqual(
    [...route.sequence.slice(1, -1)].sort((a, b) => a - b),
    Array.from({ length: n }, (_, i) => i + 1),
  );
  let meters = 0;
  let seconds = 0;
  for (let i = 1; i < route.sequence.length; i++) {
    meters += matrix.distances[route.sequence[i - 1]][route.sequence[i]];
    seconds += matrix.durations[route.sequence[i - 1]][route.sequence[i]];
  }
  assert.equal(route.totalDistance, meters);
  assert.equal(route.totalDuration, seconds);
}

const out = process.argv[2];
if (!out || process.argv.length !== 3)
  throw new Error('Podaj katalog wyników: npm run benchmark:routing -- <folder>');
mkdirSync(out, { recursive: true });
const network = streetNetwork();
const warmup = instance(network, 50, -1);
for (let i = 0; i < 6; i++) {
  nn.solve(warmup.depot, warmup.stops, warmup.matrix);
  twoOpt.solve(warmup.depot, warmup.stops, warmup.matrix);
}
const rows = ['stops,instance,repeat,algorithm,distance_m,duration_s,compute_ms'];
for (const stops of stopsBySize)
  for (let index = 1; index <= instancesPerSize; index++) {
    const data = instance(network, stops, index);
    for (let trial = 1; trial <= repeats; trial++) {
      const solve = (optimizer: NearestNeighborOptimizer | TwoOptOptimizer) =>
        optimizer.solve(data.depot, data.stops, data.matrix);
      const first = solve(trial % 2 ? nn : twoOpt);
      const second = solve(trial % 2 ? twoOpt : nn);
      const [baseline, refined] = trial % 2 ? [first, second] : [second, first];
      validate(baseline, stops, data.matrix);
      validate(refined, stops, data.matrix);
      assert(refined.totalDistance <= baseline.totalDistance, '2-opt worsened distance');
      for (const [name, route] of [
        ['NN', baseline],
        ['NN_2OPT', refined],
      ] as const)
        rows.push(
          [
            stops,
            index,
            trial,
            name,
            route.totalDistance,
            route.totalDuration,
            route.computeTimeMs.toFixed(6),
          ].join(','),
        );
    }
  }
const meta = {
  seed,
  stopsBySize,
  instancesPerSize,
  repeats,
  budgetMs,
  node: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model ?? 'unknown',
};
writeFileSync(join(out, 'measurements.csv'), rows.join('\n') + '\n', { flag: 'wx' });
writeFileSync(join(out, 'environment.json'), JSON.stringify(meta, null, 2) + '\n', { flag: 'wx' });
console.log(`Saved ${rows.length - 1} route measurements to ${out}`);
