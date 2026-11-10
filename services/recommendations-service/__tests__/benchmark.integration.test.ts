import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
  const csv = await CsvBenchmarkSink.create(filename);
  const postgres = new PostgresBenchmarkSink(database);
  await postgres.assertReady();
  try {
    const summary = await runBenchmark(
      { ...defaultBenchmarkConfig(), scenarios: ['S2', 'S8'], instancesPerScenario: 1, runs: 1 },
      {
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
  const before = await database.query('SELECT "record" FROM "BenchmarkRun" ORDER BY "id"');
  expect(before.rows).toHaveLength(6);
  expect(
    before.rows
      .filter(({ record }) => record.scenarioId === 'S8')
      .every(({ record }) => !record.feasible && record.objectiveValue === null),
  ).toBe(true);
  expect(await importBenchmarkCsv(filename, postgres)).toBe(6);
  expect(await importBenchmarkCsv(filename, postgres)).toBe(6);
  const after = await database.query('SELECT "record" FROM "BenchmarkRun" ORDER BY "id"');
  expect(after.rows).toEqual(before.rows);
  const conflicting = { ...before.rows[0].record, message: 'changed after persistence' };
  await expect(postgres.write(conflicting)).rejects.toThrow('different content');
});
