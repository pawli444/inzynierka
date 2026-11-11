import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { benchmarkEnvironment } from '../services/recommendations-service/src/benchmark/environment.ts';
import {
  defaultBenchmarkConfig,
  runBenchmark,
  validateBenchmarkConfig,
} from '../services/recommendations-service/src/benchmark/runner.ts';
import type { BenchmarkConfig } from '../services/recommendations-service/src/benchmark/types.ts';
import {
  benchmarkPgPool,
  combineBenchmarkSinks,
  CsvBenchmarkSink,
  PostgresBenchmarkSink,
} from '../services/recommendations-service/src/benchmark/storage.ts';
import { benchmarkDatabaseUrl } from './benchmark-database.ts';
import { OPTIMIZER_DEFAULTS } from '../services/recommendations-service/src/config/optimizer-defaults.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      scenarios: { type: 'string', default: 'all' },
      split: { type: 'string', default: 'tuning' },
      instances: { type: 'string', default: '5' },
      runs: { type: 'string', default: '30' },
      warmups: { type: 'string', default: '3' },
      'time-limit-ms': { type: 'string', default: '10000' },
      'hard-timeout-ms': { type: 'string' },
      seed: { type: 'string', default: 'nutriplan-benchmark-v1' },
      purpose: { type: 'string', default: 'pilot' },
      pool: { type: 'string', default: 'full' },
      storage: { type: 'string', default: 'both' },
      out: { type: 'string', default: 'benchmarks/results.csv' },
      'ga-config': { type: 'string' },
      help: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(`npm run benchmark -- --scenarios all --runs 30 --out benchmarks/results.csv
Options: --split tuning|evaluation --instances 5 --warmups 3 --time-limit-ms 10000
         --hard-timeout-ms 11000 --seed <seed> --purpose pilot|final|watchdog-check
         --pool full|top-n --storage both|csv --ga-config <JSON file>
Defaults: tuning pilot, all scenarios, 5 instances, 30 runs, PostgreSQL + CSV.
Final evaluation is run after I-038; specify --split evaluation --purpose final.
Output files are never overwritten. --storage csv explicitly enables an offline pilot.`);
    return;
  }
  if (!['both', 'csv'].includes(values.storage!)) throw new Error('--storage must be both or csv');
  const defaults = defaultBenchmarkConfig();
  let gaOverrides = {};
  if (values['ga-config']) {
    gaOverrides = JSON.parse(await readFile(values['ga-config'], 'utf8'));
    if (!gaOverrides || typeof gaOverrides !== 'object' || Array.isArray(gaOverrides))
      throw new Error('GA configuration must be an object');
    for (const key of Object.keys(gaOverrides)) {
      if (!(key in defaults.genetic) || ['seed', 'timeLimitMs'].includes(key))
        throw new Error(`Unsupported GA parameter: ${key}`);
    }
  }
  const config: BenchmarkConfig = {
    ...defaults,
    scenarios:
      values.scenarios === 'all'
        ? defaults.scenarios
        : (values.scenarios!.split(',') as BenchmarkConfig['scenarios']),
    split: values.split as BenchmarkConfig['split'],
    instancesPerScenario: Number(values.instances),
    runs: Number(values.runs),
    warmups: Number(values.warmups),
    timeLimitMs: Number(values['time-limit-ms']),
    hardTimeoutMs: Number(values['hard-timeout-ms'] ?? Number(values['time-limit-ms']) + 1000),
    masterSeed: values.seed!,
    purpose: values.purpose as BenchmarkConfig['purpose'],
    poolMode: values.pool as BenchmarkConfig['poolMode'],
    genetic: { ...defaults.genetic, ...gaOverrides },
  };
  validateBenchmarkConfig(config);
  if (config.purpose === 'final' && values.storage !== 'both')
    throw new Error('Final evaluation requires PostgreSQL + CSV storage');
  if (
    config.purpose === 'final' &&
    (!OPTIMIZER_DEFAULTS.frozen ||
      JSON.stringify(config.genetic) !== JSON.stringify(defaults.genetic))
  )
    throw new Error(
      'Final evaluation requires the frozen I-038 configuration without GA overrides',
    );
  const environment = await benchmarkEnvironment(fileURLToPath(new URL('../', import.meta.url)));
  const sessionId = randomUUID();
  const out = values.out!;
  const manifestPath = `${out}.manifest.json`;
  const database = values.storage === 'both' ? benchmarkPgPool(benchmarkDatabaseUrl()) : null;
  let csv: CsvBenchmarkSink | undefined;
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  try {
    const pg = database ? new PostgresBenchmarkSink(database) : null;
    if (pg) await pg.assertReady();
    csv = await CsvBenchmarkSink.create(out);
    const manifest = {
      schemaVersion: 1,
      sessionId,
      startedAt: new Date().toISOString(),
      storage: values.storage,
      config,
      environment,
    };
    await writeFile(
      manifestPath,
      JSON.stringify({ ...manifest, state: 'running' }, null, 2) + '\n',
      { flag: 'wx' },
    );
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    let lastProgress = 0;
    console.log(
      `Session ${sessionId}: ${config.scenarios.length * config.instancesPerScenario * 3 * config.runs} measured runs, ${config.warmups} discarded warmups per instance/method, ${values.storage} storage.`,
    );
    try {
      const summary = await runBenchmark(config, {
        sink: pg ? combineBenchmarkSinks(csv, pg) : csv,
        environment,
        sessionId,
        signal: controller.signal,
        onProgress(progress) {
          if (progress.elapsedMs - lastProgress < 1000 && progress.completed !== progress.total)
            return;
          lastProgress = progress.elapsedMs;
          console.log(
            `${progress.completed}/${progress.total} ${progress.scenarioId}[${progress.instanceIndex}] ${progress.algorithm} ${progress.phase}; estimated remaining ${Math.ceil(progress.estimatedRemainingMs / 1000)} s`,
          );
        },
      });
      await writeFile(
        manifestPath,
        JSON.stringify(
          {
            ...manifest,
            state: summary.errors ? 'complete-with-errors' : 'complete',
            completedAt: new Date().toISOString(),
            summary,
          },
          null,
          2,
        ) + '\n',
      );
      console.log(`Saved ${summary.measured} rows to ${out}; errors: ${summary.errors}.`);
      if (summary.errors) process.exitCode = 1;
    } catch (error) {
      await writeFile(
        manifestPath,
        JSON.stringify(
          {
            ...manifest,
            state: controller.signal.aborted ? 'interrupted' : 'failed',
            stoppedAt: new Date().toISOString(),
          },
          null,
          2,
        ) + '\n',
      );
      throw error;
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await csv?.close();
    await database?.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
