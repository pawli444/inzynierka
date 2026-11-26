import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import { benchmarkDatabaseUrl } from '../../../scripts/benchmark-database.ts';
import {
  benchmarkPgPool,
  combineBenchmarkSinks,
  CsvBenchmarkSink,
  PostgresBenchmarkSink,
} from '../src/benchmark/storage.ts';
import { importBenchmarkCsv } from '../src/benchmark/import.ts';
import { defaultBenchmarkConfig, runBenchmark } from '../src/benchmark/runner.ts';
import { GreedyOptimizer } from '../src/optimizers/greedy.ts';
import { createRedisClient, issueAccessToken } from '@nutriplan/common';
import request from 'supertest';
import { parse } from 'csv-parse/sync';
import { createRecommendationsApp } from '../src/app.ts';
import { createRecommendationsDatabase } from '../src/database.ts';
import { benchmarkJobs } from '../src/benchmark/jobs.ts';

// Every test run owns an isolated schema; never reset the users/menu databases.
const schema = `benchmark_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(benchmarkDatabaseUrl(process.env, true));
url.searchParams.delete('schema');
const administration = benchmarkPgPool(url.toString());
url.searchParams.set('schema', schema);
const database = benchmarkPgPool(url.toString());
let created = false;
let directory: string | undefined;

beforeAll(async () => {
  await administration.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  const sql = await readFile(
    new URL('../prisma/migrations/202611100001_benchmark_runs/migration.sql', import.meta.url),
    'utf8',
  );
  await database.query(sql);
  directory = await mkdtemp(path.join(os.tmpdir(), 'nutriplan-benchmark-db-'));
});

afterAll(async () => {
  await database.end();
  if (created) await administration.query(`DROP SCHEMA "${schema}" CASCADE`);
  await administration.end();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it('persists the same rows in CSV and PostgreSQL and reimports without duplicates', async () => {
  const filename = path.join(directory!, 'results.csv');
  const sessionId = randomUUID();
  const readSession = () =>
    database.query('SELECT "record" FROM "BenchmarkRun" WHERE "sessionId" = $1 ORDER BY "id"', [
      sessionId,
    ]);
  const csv = await CsvBenchmarkSink.create(filename);
  const postgres = new PostgresBenchmarkSink(database);
  await postgres.assertReady();
  try {
    const summary = await runBenchmark(
      { ...defaultBenchmarkConfig(), scenarios: ['S2', 'S8'], instancesPerScenario: 1, runs: 1 },
      {
        sessionId,
        environment: {
          codeCommit: 'integration',
          codeDirty: true,
          sourceHash: 'test',
          nodeVersion: process.version,
          platform: process.platform,
          architecture: process.arch,
          osRelease: 'test',
          cpuModel: 'test',
          logicalCpus: 1,
          totalMemoryBytes: 1,
        },
        sink: combineBenchmarkSinks(csv, postgres),
        workerFactory: async (algorithm) => ({
          async solve(profile, meals, options) {
            const result = await new GreedyOptimizer().solve(profile, meals, options);
            return {
              result: { ...result, algorithm },
              solveTimeMs: 1,
              transportTimeMs: 1,
              workerLost: false,
            };
          },
          async close() {},
        }),
      },
    );
    expect(summary.measured).toBe(6);
  } finally {
    await csv.close();
  }
  const before = await readSession();
  expect(before.rows).toHaveLength(6);
  expect(
    before.rows
      .filter(({ record }) => record.scenarioId === 'S8')
      .every(({ record }) => !record.feasible && record.objectiveValue === null),
  ).toBe(true);
  expect(await importBenchmarkCsv(filename, postgres)).toBe(6);
  expect(await importBenchmarkCsv(filename, postgres)).toBe(6);
  const after = await readSession();
  expect(after.rows).toEqual(before.rows);
  const conflicting = { ...before.rows[0].record, message: 'changed after persistence' };
  await expect(postgres.write(conflicting)).rejects.toThrow('different content');
});

it('protects benchmark administration, runs a demo in the background, and shows CSV-consistent results', async () => {
  const db = createRecommendationsDatabase(url.href);
  const redis = createRedisClient(
    `redis://:${process.env.TEST_REDIS_PASSWORD ?? 'test-only-password'}@127.0.0.1:${process.env.TEST_REDIS_PORT ?? '6380'}/11`,
  );
  const settings = {
    databaseUrl: url.href,
    redisUrl: 'unused',
    port: 3004,
    jwtSecret: 'benchmark-http-test-secret-'.repeat(2),
    serviceToken: 'benchmark-http-test-service-'.repeat(2),
    usersUrl: 'http://unused.test',
    menuUrl: 'http://unused.test',
    allowedOrigins: [],
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const jobs = benchmarkJobs(db, redis, async (config, options) => {
    await gate;
    return runBenchmark(config, options);
  });
  const app = createRecommendationsApp({ db, redis, config: settings, benchmark: jobs });
  const prefix = '/api/v1/admin/benchmarks';
  const token = (role: 'CLIENT' | 'ADMIN') =>
    issueAccessToken({ role, id: randomUUID() }, settings.jwtSecret);
  const admin = token('ADMIN');
  const client = token('CLIENT');
  const get = (suffix = '') =>
    request(app)
      .get(prefix + suffix)
      .auth(admin, { type: 'bearer' });
  const start = (body: object, actor = admin) =>
    request(app)
      .post(prefix + '/run')
      .auth(actor, { type: 'bearer' })
      .send(body);
  try {
    const csvPath = path.join(directory!, 'imported-results.csv');
    const raw = gunzipSync(
      await readFile(new URL('../../../benchmarks/i034-s2/results.csv.gz', import.meta.url)),
    );
    await writeFile(csvPath, raw);
    expect(await importBenchmarkCsv(csvPath, new PostgresBenchmarkSink(database))).toBe(15);
    const csv = parse(raw, { columns: true }) as Array<{
      sessionId: string;
      algorithm: string;
      scenarioId: string;
      id: string;
      status: string;
      solveTimeMs: string;
      feasible: string;
      objectiveValue: string;
    }>;
    const importedSession = csv[0].sessionId;
    for (const endpoint of ['', '/summary', '/jobs/' + importedSession]) {
      await request(app)
        .get(prefix + endpoint)
        .expect(401);
      await request(app)
        .get(prefix + endpoint)
        .auth(client, { type: 'bearer' })
        .expect(403);
    }
    await start({ scenarioId: 'S2' }, client).expect(403);
    await start({ scenarioId: 'S99' }).expect(400);
    await get('?scenarioId=S99').expect(400);
    const list = await get()
      .query({ sessionId: importedSession, scenarioId: 'S2', algorithm: 'GENETIC' })
      .expect(200);
    const matching = csv.filter((row) => row.scenarioId === 'S2' && row.algorithm === 'GENETIC');
    expect(list.body.data).toHaveLength(matching.length);
    for (const row of list.body.data) {
      const original = matching.find((entry) => entry.id === row.id);
      expect(original).toBeDefined();
      expect(row).toMatchObject({
        status: original!.status,
        solveTimeMs: Number(original!.solveTimeMs),
      });
    }
    const summary = await get('/summary')
      .query({ sessionId: importedSession, scenarioId: 'S2', algorithm: 'GENETIC' })
      .expect(200);
    const feasible = matching.filter((row) => row.feasible === 'true');
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return (
        (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
      );
    };
    expect(summary.body.meta).toEqual({ sessionId: importedSession });
    expect(summary.body.data).toHaveLength(1);
    expect(summary.body.data[0]).toMatchObject({
      algorithm: 'GENETIC',
      runs: matching.length,
      feasibleRuns: feasible.length,
      feasibleRate: feasible.length / matching.length,
    });
    expect(summary.body.data[0].medianSolveTimeMs).toBeCloseTo(
      median(matching.map((row) => Number(row.solveTimeMs))),
    );
    if (feasible.length)
      expect(summary.body.data[0].medianObjectiveValue).toBeCloseTo(
        median(feasible.map((row) => Number(row.objectiveValue))),
      );
    else expect(summary.body.data[0].medianObjectiveValue).toBeNull();
    const reply = await start({ scenarioId: 'S8' }).expect(202);
    const id = reply.body.data.id;
    expect(reply.body.data.state).toBe('RUNNING');
    await start({ scenarioId: 'S2' }).expect(409);
    await request(app).get('/health').expect(200);
    const status = `/jobs/${id}`;
    const running = await get(status).expect(200);
    expect(running.body.data.state).toBe('RUNNING');
    release();
    let result;
    for (let retry = 0; retry < 80; retry++) {
      result = (await get(status).expect(200)).body.data;
      if (result.state !== 'RUNNING') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(result).toMatchObject({ id, state: 'COMPLETE', measured: 3 });
    const measured = await get().query({ sessionId: id }).expect(200);
    expect(measured.body.data.map((row) => row.algorithm).sort()).toEqual([
      'GENETIC',
      'GREEDY',
      'MILP',
    ]);
  } finally {
    release();
    await jobs.stop();
    await redis.quit();
    await db.$disconnect();
  }
});
