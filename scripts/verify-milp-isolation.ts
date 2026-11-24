import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRedisClient } from '@nutriplan/common';
import { createRecommendationsApp } from '../services/recommendations-service/src/app.ts';
import {
  benchmarkSolverInput,
  generateBenchmarkInstance,
} from '../services/recommendations-service/src/benchmark/instances.ts';
import type { BenchmarkScenarioId } from '../services/recommendations-service/src/benchmark/scenarios.ts';
import { createRecommendationsDatabase } from '../services/recommendations-service/src/database.ts';
import { evaluatePlan } from '../services/recommendations-service/src/evaluation/evaluate-plan.ts';
import { MilpOptimizer } from '../services/recommendations-service/src/optimizers/milp.ts';

const manifest = JSON.parse(
  await readFile(
    new URL('../docs/thesis/data/i039/results-10s.csv.manifest.json', import.meta.url),
    'utf8',
  ),
);
const timeLimitMs = 10_000;
const hardTimeoutMs = 12_000;
const optimizer = new MilpOptimizer();

async function solve(scenarioId: BenchmarkScenarioId) {
  const instance = generateBenchmarkInstance({
    scenarioId,
    split: 'evaluation',
    instanceIndex: 0,
    masterSeed: manifest.config.masterSeed,
  });
  const { profile, rules, mealPool } = benchmarkSolverInput(instance);
  const started = performance.now();
  const result = await optimizer.solve(profile, mealPool, { rules, timeLimitMs, hardTimeoutMs });
  const wallMs = performance.now() - started;
  process.stderr.write(`${scenarioId} ${result.status} (${wallMs.toFixed(0)} ms)\n`);
  assert.ok(result.plan && result.feasible, `Missing feasible plan in ${scenarioId}`);
  const evaluation = evaluatePlan(result.plan, profile, rules);
  assert.ok(evaluation.feasible && evaluation.constraintViolations.length === 0);
  return {
    scenarioId,
    instanceId: instance.id,
    status: result.status,
    wallMs,
    nativeSolverMs: result.diagnostics?.solverTimeMs ?? 0,
    objectiveValue: evaluation.objectiveValue,
  };
}

const baseline = [];
for (const scenario of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] as const) {
  baseline.push(await solve(scenario));
}

// The liveness route makes no SQL or Redis calls. Use lazy clients and no provider credentials.
const databaseUrl = 'postgresql://fixture@127.0.0.1:1/milp_test';
const redisUrl = 'redis://127.0.0.1:1';
const db = createRecommendationsDatabase(databaseUrl);
const redis = createRedisClient(redisUrl, { lazyConnect: true });
const app = createRecommendationsApp({
  config: {
    nodeEnv: 'test',
    port: 0,
    databaseUrl,
    redisUrl,
    jwtSecret: 'milp-isolation-fixture-jwt-secret',
    serviceToken: 'milp-isolation-fixture-service-token',
    usersUrl: 'http://127.0.0.1:1',
    menuUrl: 'http://127.0.0.1:1',
    allowedOrigins: [],
  },
  db,
  redis,
});
const server = app.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const healthUrl = `http://127.0.0.1:${address.port}/health`;
  let pending = true;
  const overlapStarted = performance.now();
  const samples: Array<{ completedAtMs: number; durationMs: number }> = [];
  const checkHealth = async () => {
    while (pending) {
      const sentAt = performance.now();
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: 'ok' });
      const receivedAt = performance.now();
      if (pending)
        samples.push({
          completedAtMs: receivedAt - overlapStarted,
          durationMs: receivedAt - sentAt,
        });
      await delay(250);
    }
  };
  const [stress] = await Promise.all([
    solve('S10').finally(() => {
      pending = false;
    }),
    checkHealth(),
  ]);
  assert.ok(stress.nativeSolverMs >= 9500, 'Fixture did not exercise the native 10 s window');
  assert.ok(samples.length >= 10 && samples[0].completedAtMs < 1500);
  assert.ok(
    samples.at(-1)!.completedAtMs >= 8500,
    'Health was not served late in the solve window',
  );
  console.log(
    JSON.stringify(
      {
        task: 'I-033',
        date: new Date().toISOString(),
        nodeVersion: process.version,
        timeLimitMs,
        hardTimeoutMs,
        benchmarkSeed: manifest.config.masterSeed,
        baseline,
        isolation: {
          ...stress,
          requestPath: '/health',
          completedDuringSolve: samples.length,
          firstCompletedAtMs: samples[0].completedAtMs,
          lastCompletedAtMs: samples.at(-1)!.completedAtMs,
          maxDurationMs: Math.max(...samples.map(({ durationMs }) => durationMs)),
        },
      },
      null,
      2,
    ),
  );
} finally {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  redis.disconnect();
  await db.$disconnect();
}
