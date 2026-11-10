import 'dotenv/config';
import { parseArgs } from 'node:util';
import { importBenchmarkCsv } from '../services/recommendations-service/src/benchmark/import.ts';
import {
  benchmarkPgPool,
  PostgresBenchmarkSink,
} from '../services/recommendations-service/src/benchmark/storage.ts';
import { benchmarkDatabaseUrl } from './benchmark-database.ts';

async function main() {
  const { values } = parseArgs({
    options: { csv: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });
  if (!values.csv) throw new Error('Usage: npm run benchmark:import -- --csv <results.csv>');
  const pool = benchmarkPgPool(benchmarkDatabaseUrl());
  try {
    const sink = new PostgresBenchmarkSink(pool);
    await sink.assertReady();
    console.log(
      `Imported ${await importBenchmarkCsv(values.csv, sink)} rows (existing IDs preserved).`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
