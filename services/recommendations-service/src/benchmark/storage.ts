import { open, mkdir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import type { BenchmarkRecord, BenchmarkSink } from './types.ts';

export const CSV_COLUMNS = [
  'id',
  'sessionId',
  'createdAt',
  'purpose',
  'scenarioId',
  'split',
  'instanceId',
  'instanceIndex',
  'algorithm',
  'runIndex',
  'dataSeed',
  'solverSeed',
  'generatorVersion',
  'dataHash',
  'inputHash',
  'menuSize',
  'poolSize',
  'poolMode',
  'timeLimitMs',
  'hardTimeoutMs',
  'status',
  'feasible',
  'solveTimeMs',
  'timingKind',
  'nativeSolveTimeMs',
  'transportTimeMs',
  'warmupAttempts',
  'warmupCompleted',
  'calorieMape',
  'macroMape',
  'totalCost',
  'diversityScore',
  'diversityEntropy',
  'normalizedDiversityEntropy',
  'constraintViolations',
  'objectiveValue',
  'message',
  'config',
  'environment',
  'diagnostics',
] as const satisfies readonly (keyof BenchmarkRecord)[];

export function benchmarkCsvRow(record: BenchmarkRecord): string {
  return (
    CSV_COLUMNS.map((key) => {
      const value = record[key];
      if (value === null) return '';
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `"${text.replaceAll('"', '""')}"`;
    }).join(',') + '\n'
  );
}

export class CsvBenchmarkSink implements BenchmarkSink {
  private constructor(private readonly file: FileHandle) {}

  static async create(filename: string) {
    await mkdir(path.dirname(path.resolve(filename)), { recursive: true });
    const file = await open(filename, 'wx');
    try {
      await file.write(CSV_COLUMNS.join(',') + '\n');
      await file.sync();
      return new CsvBenchmarkSink(file);
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async write(record: BenchmarkRecord) {
    await this.file.write(benchmarkCsvRow(record));
    // A DB outage must leave the CSV prefix available for idempotent reimport.
    await this.file.sync();
  }

  async close() {
    await this.file.close();
  }
}

export function benchmarkPgPool(connectionString: string) {
  const url = new URL(connectionString);
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:')
    throw new Error('Benchmark storage requires a PostgreSQL URL');
  const schema = url.searchParams.get('schema') ?? 'public';
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Invalid benchmark database schema');
  url.searchParams.delete('schema');
  return new Pool({
    connectionString: url.toString(),
    options: `-c search_path=${schema}`,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
}

export class PostgresBenchmarkSink implements BenchmarkSink {
  constructor(private readonly database: Pick<Pool, 'query'>) {}

  async assertReady() {
    const result = await this.database.query('SELECT to_regclass(\'"BenchmarkRun"\') AS name');
    if (!result.rows[0]?.name)
      throw new Error('BenchmarkRun is missing; run npm run db:migrate:recommendations');
  }

  async write(record: BenchmarkRecord) {
    const result = await this.database.query(
      `
      INSERT INTO "BenchmarkRun" (
        "id", "sessionId", "scenarioId", "split", "instanceId", "algorithm", "runIndex",
        "status", "feasible", "timeLimitMs", "solveTimeMs", "objectiveValue", "record", "createdAt"
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
      ON CONFLICT ("id") DO NOTHING
    `,
      [
        record.id,
        record.sessionId,
        record.scenarioId,
        record.split,
        record.instanceId,
        record.algorithm,
        record.runIndex,
        record.status,
        record.feasible,
        record.timeLimitMs,
        record.solveTimeMs,
        record.objectiveValue,
        JSON.stringify(record),
        record.createdAt,
      ],
    );
    if (result.rowCount === 0) {
      const existing = await this.database.query(
        'SELECT "id" FROM "BenchmarkRun" WHERE "id"=$1 AND "record"=$2::jsonb',
        [record.id, JSON.stringify(record)],
      );
      if (existing.rowCount !== 1)
        throw new Error('Benchmark row ID already exists with different content');
    }
  }
}

/** CSV is durable before PostgreSQL. On failure, stop; benchmark:import repairs missing DB rows. */
export function combineBenchmarkSinks(csv: BenchmarkSink, database: BenchmarkSink): BenchmarkSink {
  return {
    async write(record) {
      await csv.write(record);
      await database.write(record);
    },
  };
}
