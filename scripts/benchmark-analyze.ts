import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readReportInputs } from '../services/recommendations-service/src/benchmark/report.ts';
import {
  defaultBenchmarkConfig,
  validateBenchmarkConfig,
} from '../services/recommendations-service/src/benchmark/runner.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      csv: { type: 'string', multiple: true },
      out: { type: 'string', default: 'benchmarks/analysis' },
      python: { type: 'string', default: '.venv-benchmark/bin/python' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'npm run benchmark:analyze -- --csv <final.csv> --out <new-directory> [--python <interpreter>]',
    );
    return;
  }
  if (!values.csv?.length) throw new Error('Provide final evaluation CSV using --csv');
  const { report, sources, records } = await readReportInputs(values.csv);
  const defaults = defaultBenchmarkConfig();
  if (report.cohort.purpose !== 'final' || report.cohort.split !== 'evaluation')
    throw new Error('Inference requires final evaluation, not tuning/pilot data');
  for (const row of records) {
    validateBenchmarkConfig(row.config);
    if (
      row.config.configurationId !== defaults.configurationId ||
      JSON.stringify(row.config.genetic) !== JSON.stringify(defaults.genetic) ||
      JSON.stringify(row.config.rules) !== JSON.stringify(defaults.rules)
    )
      throw new Error('Final analysis requires the frozen I-038 settings');
  }
  const measurementKeys = new Set<string>();
  for (const row of records) {
    const key = JSON.stringify([row.instanceId, row.algorithm, row.runIndex]);
    if (measurementKeys.has(key)) throw new Error('Repeated instance/method/run across sessions');
    measurementKeys.add(key);
  }
  if (
    report.warnings.some(
      (warning) =>
        warning.startsWith('Niepełna sesja') ||
        warning.includes('mniej niż 5') ||
        warning.includes('mniej niż 30'),
    )
  )
    throw new Error('Final analysis requires complete sessions, five instances and thirty runs');
  const preflight = spawnSync(values.python!, ['-c', 'import scipy'], { encoding: 'utf8' });
  if (preflight.status !== 0)
    throw new Error(
      'Install benchmarks/requirements-analysis.txt in the benchmark Python environment',
    );
  const out = path.resolve(values.out!);
  await mkdir(path.dirname(out), { recursive: true });
  await mkdir(out);
  const input = path.join(out, 'validated-records.json');
  await writeFile(input, JSON.stringify(records));
  const run = spawnSync(
    values.python!,
    ['scripts/analyze-benchmark.py', input, path.join(out, 'statistics.json')],
    { encoding: 'utf8' },
  );
  if (run.status !== 0) throw new Error(run.stderr || run.error?.message || 'Analysis failed');
  const statistics = JSON.parse(await readFile(path.join(out, 'statistics.json'), 'utf8'));
  await writeFile(
    path.join(out, 'manifest.json'),
    JSON.stringify(
      {
        sources,
        cohort: report.cohort,
        rows: records.length,
        warnings: report.warnings,
        scipyVersion: statistics.scipyVersion,
        analysisSources: await Promise.all(
          [
            'scripts/benchmark-analyze.ts',
            'scripts/analyze-benchmark.py',
            'benchmarks/requirements-analysis.txt',
          ].map(async (file) => ({
            path: file,
            sha256: createHash('sha256')
              .update(await readFile(file))
              .digest('hex'),
          })),
        ),
      },
      null,
      2,
    ),
  );
  const table = [
    '| Scenariusz | Para | Metryka | N instancji | Wykluczone | Mediana różnic | p | p Holm | Efekt r |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...statistics.comparisons.map(
      (row: {
        scenario: string;
        left: string;
        right: string;
        metric: string;
        n: number;
        excludedInstances: number;
        medianDifference: number | null;
        p: number | null;
        pHolm?: number;
        rankBiserial: number | null;
      }) =>
        `| ${row.scenario} | ${row.left}–${row.right} | ${row.metric} | ${row.n} | ${row.excludedInstances} | ${row.medianDifference ?? '—'} | ${row.p ?? '—'} | ${row.pHolm ?? '—'} | ${row.rankBiserial ?? '—'} |`,
    ),
  ].join('\n');
  await writeFile(path.join(out, 'paired-tests.md'), table + '\n');
  console.log(`Saved paired statistics and provenance to ${out}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
