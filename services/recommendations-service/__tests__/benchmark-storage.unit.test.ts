import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { jest } from '@jest/globals';
import { parse } from 'csv-parse/sync';
import type { Pool } from 'pg';
import {
  CsvBenchmarkSink,
  CSV_COLUMNS,
  PostgresBenchmarkSink,
  combineBenchmarkSinks,
} from '../src/benchmark/storage.ts';
import { benchmarkRecordFromCsv, importBenchmarkCsv } from '../src/benchmark/import.ts';
import { defaultBenchmarkConfig, runBenchmark } from '../src/benchmark/runner.ts';
import type { BenchmarkEnvironment, BenchmarkRecord } from '../src/benchmark/types.ts';
import { GreedyOptimizer } from '../src/optimizers/greedy.ts';
import { benchmarkDatabaseUrl } from '../../../scripts/benchmark-database.ts';

const environment: BenchmarkEnvironment = {
  codeCommit: 'commit',
  codeDirty: false,
  sourceHash: 'hash',
  nodeVersion: 'v24',
  platform: 'test',
  architecture: 'x64',
  osRelease: 'test',
  cpuModel: 'test',
  logicalCpus: 1,
  totalMemoryBytes: 1,
};

async function sampleRecord() {
  const records: BenchmarkRecord[] = [];
  await runBenchmark(
    { ...defaultBenchmarkConfig(), scenarios: ['S2'], instancesPerScenario: 1, runs: 1 },
    {
      environment,
      sink: {
        async write(record) {
          records.push(record);
        },
      },
      workerFactory: async (algorithm) => ({
        async solve(profile, meals, options) {
          const result = await new GreedyOptimizer().solve(profile, meals, options);
          return {
            result: { ...result, algorithm },
            solveTimeMs: 10,
            transportTimeMs: 11,
            workerLost: false,
          };
        },
        async close() {},
      }),
    },
  );
  return records[0];
}

describe('benchmark storage', () => {
  let directory: string;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'nutriplan-csv-'));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('round-trips CSV quoting, JSON, nulls and multiline messages and preserves existing files', async () => {
    const record = await sampleRecord();
    record.message = 'message with "quotes", commas\nand newline';
    const filename = path.join(directory, 'quoted.csv');
    const sink = await CsvBenchmarkSink.create(filename);
    await sink.write(record);
    await sink.close();
    const text = await readFile(filename, 'utf8');
    expect(text.split('\n')[0].split(',')).toEqual([...CSV_COLUMNS]);
    expect(benchmarkRecordFromCsv(parse(text, { columns: true })[0])).toEqual(record);
    const imported: BenchmarkRecord[] = [];
    expect(
      await importBenchmarkCsv(filename, {
        async write(row) {
          imported.push(row);
        },
      }),
    ).toBe(1);
    expect(imported).toEqual([record]);
    await expect(CsvBenchmarkSink.create(filename)).rejects.toThrow();
    expect(await readFile(filename, 'utf8')).toBe(text);
  });

  it('uses parameterized PostgreSQL inserts and makes replay idempotent by row ID', async () => {
    const record = await sampleRecord();
    record.message = "'); DROP TABLE users; --";
    const query = jest
      .fn<Pool['query']>()
      .mockResolvedValue({ rows: [{ name: 'BenchmarkRun' }], rowCount: 1 } as never);
    const sink = new PostgresBenchmarkSink({ query } as unknown as Pick<Pool, 'query'>);
    await sink.assertReady();
    await sink.write(record);
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT ("id") DO NOTHING');
    expect(sql).not.toContain(record.message);
    expect(params[0]).toBe(record.id);
    expect(JSON.parse(params[12] as string)).toEqual(record);
  });

  it('keeps a durable CSV row when the database fails so replay can repair it', async () => {
    const record = await sampleRecord();
    const filename = path.join(directory, 'failure.csv');
    const csv = await CsvBenchmarkSink.create(filename);
    const sink = combineBenchmarkSinks(csv, {
      async write() {
        throw new Error('database offline');
      },
    });
    await expect(sink.write(record)).rejects.toThrow('database offline');
    await csv.close();
    const recovered: BenchmarkRecord[] = [];
    expect(
      await importBenchmarkCsv(filename, {
        async write(row) {
          recovered.push(row);
        },
      }),
    ).toBe(1);
    expect(recovered).toEqual([record]);
  });

  it('rejects corrupted numeric and boolean fields and quality metrics for missing candidates', async () => {
    const record = await sampleRecord();
    const filename = path.join(directory, 'validation.csv');
    const sink = await CsvBenchmarkSink.create(filename);
    await sink.write(record);
    await sink.close();
    const row = parse(await readFile(filename, 'utf8'), { columns: true })[0];
    expect(() => benchmarkRecordFromCsv({ ...row, solveTimeMs: 'NaN' })).toThrow();
    expect(() => benchmarkRecordFromCsv({ ...row, feasible: 'yes' })).toThrow();
    expect(() => benchmarkRecordFromCsv({ ...row, feasible: 'false' })).toThrow();
    expect(() => benchmarkRecordFromCsv({ id: 'partial' })).toThrow();
  });

  it('resolves isolated test databases and encodes special characters in local passwords', () => {
    const explicit = 'postgresql://test@127.0.0.1:9876/custom?schema=bench';
    expect(benchmarkDatabaseUrl({ TEST_RECOMMENDATIONS_DATABASE_URL: explicit }, true)).toBe(
      explicit,
    );
    const shared = new URL(
      benchmarkDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://test@127.0.0.1:9876/shared' }, true),
    );
    expect(shared.port).toBe('9876');
    expect(shared.pathname).toBe('/shared');
    expect(shared.searchParams.get('schema')).toBe('recommendations');
    const local = new URL(benchmarkDatabaseUrl({ POSTGRES_PASSWORD: 'special@:/?#password' }));
    expect(decodeURIComponent(local.password)).toBe('special@:/?#password');
    expect(local.pathname).toBe('/recommendations');
    expect(() => benchmarkDatabaseUrl({})).toThrow('POSTGRES_PASSWORD');
  });
});
