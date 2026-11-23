import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, open, access, appendFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { readHostLoad } from './performance-host.ts';

const { values } = parseArgs({
  options: {
    phase: { type: 'string' },
    study: { type: 'string' },
  },
});
if (!['before', 'after'].includes(values.phase ?? '') || !values.study)
  throw new Error(
    'Usage: node --import tsx scripts/performance-study.ts --phase before|after --study testing/load-results/NAME',
  );
const study = resolve(values.study);
if (!study.startsWith(resolve('testing/load-results') + '/'))
  throw new Error('Study must be under testing/load-results');
const phase = values.phase!;
const output = join(study, phase);
await mkdir(output, { recursive: true });
const cases = [
  { name: 'load-100-cold', scenario: 'load', vus: 1, cache: 'cold' },
  { name: 'generate-1-cold', scenario: 'generate', vus: 1, cache: 'cold' },
  { name: 'generate-1-warm', scenario: 'generate', vus: 1, cache: 'warm' },
  { name: 'generate-2-warm', scenario: 'generate', vus: 2, cache: 'warm' },
  { name: 'generate-4-warm', scenario: 'generate', vus: 4, cache: 'warm' },
  { name: 'stress-500-cold', scenario: 'stress', vus: 1, cache: 'cold' },
  { name: 'spike-1000-cold', scenario: 'spike', vus: 1, cache: 'cold' },
  { name: 'smoke-1-cold', scenario: 'smoke', vus: 1, cache: 'cold' },
];
const files = ['scripts/load-test.ts', 'scripts/security-system-smoke.ts'];
for (const directory of ['scripts/load', 'load-tests'])
  for (const file of (await readdir(directory)).sort())
    if (file.endsWith('.ts')) files.push(join(directory, file));
const hashes: Record<string, string> = {};
for (const file of files)
  hashes[file] = createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const protocolSha256 = createHash('sha256').update(JSON.stringify({ cases, hashes })).digest('hex');
const manifestFile = join(output, 'manifest.json');
type Result = {
  name: string;
  directory: string;
  exitCode: number | null;
  k6ExitCode: number;
  sloPassed: boolean;
  samplingWarnings: number;
};
type Manifest = {
  phase: string;
  protocolSha256: string;
  hashes: Record<string, string>;
  commit: string;
  startedAt: string;
  completedAt?: string;
  results: Result[];
};
let manifest: Manifest;
try {
  manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  manifest = {
    phase,
    protocolSha256,
    hashes,
    commit: spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    startedAt: new Date().toISOString(),
    results: [],
  };
}
if (manifest.protocolSha256 !== protocolSha256)
  throw new Error('Measurement protocol changed; use a new study directory');
if (phase === 'after') {
  const before: Manifest = JSON.parse(await readFile(join(study, 'before/manifest.json'), 'utf8'));
  if (!before.completedAt || before.protocolSha256 !== protocolSha256)
    throw new Error('Complete identical before protocol first');
}
const save = () => writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
await save();
const image =
  'grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276';
const imageOwned =
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0;
let child: ReturnType<typeof spawn> | undefined;
let interrupted = false;
let imagePrepared = false;
const errors: unknown[] = [];
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });
try {
  for (const scenario of cases) {
    if (interrupted) throw new Error('Study interrupted');
    if (manifest.results.some((row) => row.name === scenario.name)) continue;
    const directory = join(output, scenario.name);
    const savedRunner = await access(join(directory, 'runner.json')).then(
      () => true,
      () => false,
    );
    console.log(
      JSON.stringify({
        phase,
        case: scenario.name,
        status: savedRunner ? 'validating retained run' : 'checking host',
        directory,
      }),
    );
    let code: number | null;
    if (savedRunner) {
      const saved = JSON.parse(await readFile(join(directory, 'runner.json'), 'utf8'));
      code = saved.passed ? 0 : 1;
      console.log(
        JSON.stringify({ case: scenario.name, status: 'validating retained run; no retry' }),
      );
    } else {
      const hostLoad = await readHostLoad();
      await appendFile(
        join(output, 'host-load.jsonl'),
        JSON.stringify({ at: new Date().toISOString(), case: scenario.name, ...hostLoad }) + '\n',
      );
      if (!hostLoad.quiet)
        throw new Error(
          `Host CPU is ${hostLoad.averagePercent.toFixed(1)}%; close other workloads before performance measurements (limit <${hostLoad.limitPercent}%)`,
        );
      if (!imagePrepared) {
        if (spawnSync('docker', ['pull', image], { stdio: 'inherit' }).status !== 0)
          throw new Error('Cannot prepare k6 image');
        imagePrepared = true;
      }
      console.log(JSON.stringify({ phase, case: scenario.name, status: 'started', directory }));
      const log = await open(join(output, scenario.name + '.log'), 'a');
      code = await new Promise<number | null>((done, reject) => {
        child = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            'scripts/load-test.ts',
            '--scenario',
            scenario.scenario,
            '--vus',
            String(scenario.vus),
            '--cache',
            scenario.cache,
            '--trace',
            '--output',
            directory,
          ],
          { stdio: ['ignore', log.fd, log.fd] },
        );
        child.once('error', reject);
        child.once('exit', done);
      }).finally(() => log.close());
    }
    child = undefined;
    if (interrupted) throw new Error('Study interrupted; fixture runner cleans its resources');
    // A failed performance threshold is a valid result; infrastructure failures are not.
    const metadata = JSON.parse(await readFile(join(directory, 'metadata.json'), 'utf8'));
    const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
    const runner = JSON.parse(await readFile(join(directory, 'runner.json'), 'utf8'));
    const loops = JSON.parse(await readFile(join(directory, 'event-loops.json'), 'utf8'));
    const sql = JSON.parse(await readFile(join(directory, 'postgres-statements.json'), 'utf8'));
    const stats = (await readFile(join(directory, 'docker-stats.jsonl'), 'utf8')).trim();
    const times = [
      ...new Set<number>(
        stats
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line).at),
      ),
    ]
      .filter((at) => at >= metadata.measurementStartedAt && at <= metadata.measurementEndedAt)
      .sort((a, b) => a - b);
    const edges = [metadata.measurementStartedAt, ...times, metadata.measurementEndedAt];
    const maxGapMs = Math.max(...edges.slice(1).map((at, index) => at - edges[index]));
    const adequateSampling =
      times.length >= Math.floor((metadata.durationMs / 7000) * 0.7) && maxGapMs <= 30000;
    if (
      ![0, 99].includes(metadata.exitCode) ||
      metadata.externalAttempts !== 0 ||
      !metadata.profiling.enabled ||
      !adequateSampling ||
      !runner.summaryAvailable ||
      !stats ||
      !sql.length ||
      loops.rows.length !== 8 ||
      loops.rows.some((row: { windows: unknown[] }) => !row.windows.length) ||
      !summary.metrics?.http_reqs?.values?.count
    )
      throw new Error(`Invalid measurement ${scenario.name}; inspect retained files`);
    if (metadata.exitCode === 0 && code !== 0)
      throw new Error(`Runner or cleanup failed for ${scenario.name}`);
    if (
      metadata.exitCode === 99 &&
      (code !== 1 || runner.errors.length !== 1 || !runner.errors[0].endsWith(' exited 1'))
    )
      throw new Error(
        `Unexpected runner/cleanup failure alongside k6 SLO failure: ${scenario.name}`,
      );
    manifest.results.push({
      name: scenario.name,
      directory,
      exitCode: code,
      k6ExitCode: metadata.exitCode,
      sloPassed: runner.passed,
      samplingWarnings: metadata.profiling.samplingErrors.length,
    });
    await save();
    console.log(
      JSON.stringify({ phase, case: scenario.name, status: 'measured', sloPassed: runner.passed }),
    );
  }
  manifest.completedAt = new Date().toISOString();
  await save();
} catch (error) {
  errors.push(error);
} finally {
  if (
    imageOwned &&
    imagePrepared &&
    spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0 &&
    spawnSync('docker', ['image', 'rm', image], { stdio: 'inherit' }).status !== 0
  )
    errors.push(new Error('Could not remove owned k6 image'));
}
if (errors.length) throw new AggregateError(errors, 'Performance phase did not complete');
