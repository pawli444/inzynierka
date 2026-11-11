import 'dotenv/config';
import { spawn } from 'node:child_process';
import { open, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { benchmarkEnvironment } from '../services/recommendations-service/src/benchmark/environment.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

export interface StudyMeasurement {
  state: string;
  config: { purpose: string; split: string; timeLimitMs: number };
  summary: { measured: number; errors: number };
  environment: { sourceHash: string; codeCommit: string };
}

export function checkStudyMeasurement(
  manifest: StudyMeasurement,
  limit: number,
  sourceHash: string,
) {
  if (
    manifest.state !== 'complete' ||
    manifest.summary?.measured !== 4500 ||
    manifest.summary.errors !== 0
  )
    throw new Error('Study requires a complete measurement session: 4500 rows and zero errors');
  if (
    manifest.config.purpose !== 'final' ||
    manifest.config.split !== 'evaluation' ||
    manifest.config.timeLimitMs !== limit
  )
    throw new Error('Measurement session differs from the final study protocol');
  if (manifest.environment.sourceHash !== sourceHash)
    throw new Error('Source files changed during the final study');
}

export function runStudyCommand(
  script: string,
  args: string[],
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, script), ...args], {
      cwd: root,
      stdio: 'inherit',
      signal,
    });
    child.once('error', reject);
    child.once('exit', (code, killedBy) => {
      if (code === 0) resolve();
      else reject(new Error(`${script} failed: exit=${code}, signal=${killedBy ?? 'none'}`));
    });
  });
}

async function runStudy(directory: string) {
  const environment = await benchmarkEnvironment(root);
  if (environment.codeDirty)
    throw new Error('Commit verified source changes before starting the final study');
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  const state = {
    startedAt: new Date().toISOString(),
    pid: process.pid,
    environment,
    state: 'running',
    stage: '',
    completedStages: [] as string[],
    error: null as string | null,
  };
  const save = () =>
    writeFile(path.join(directory, 'study.json'), JSON.stringify(state, null, 2) + '\n');
  try {
    for (const limit of [4000, 10000]) {
      const label = `${limit / 1000}s`;
      state.stage = `measure-${label}`;
      await save();
      const current = await benchmarkEnvironment(root);
      if (current.sourceHash !== environment.sourceHash || current.codeDirty)
        throw new Error('Source files changed before a measurement stage');
      const csv = path.join(directory, `results-${label}.csv`);
      await runStudyCommand(
        'scripts/benchmark.ts',
        [
          '--purpose',
          'final',
          '--split',
          'evaluation',
          '--scenarios',
          'all',
          '--instances',
          '5',
          '--runs',
          '30',
          '--warmups',
          '3',
          '--time-limit-ms',
          String(limit),
          '--storage',
          'both',
          '--pool',
          'full',
          '--out',
          csv,
        ],
        controller.signal,
      );
      const manifest = JSON.parse(
        await readFile(`${csv}.manifest.json`, 'utf8'),
      ) as StudyMeasurement;
      checkStudyMeasurement(manifest, limit, environment.sourceHash);
      state.completedStages.push(state.stage);
      await save();
    }
    for (const label of ['4s', '10s']) {
      const csv = path.join(directory, `results-${label}.csv`);
      for (const [kind, script] of [
        ['report', 'scripts/benchmark-report.ts'],
        ['analysis', 'scripts/benchmark-analyze.ts'],
      ]) {
        state.stage = `${kind}-${label}`;
        await save();
        await runStudyCommand(
          script,
          ['--csv', csv, '--out', path.join(directory, `${kind}-${label}`)],
          controller.signal,
        );
        state.completedStages.push(state.stage);
        await save();
      }
    }
    state.state = 'complete';
    console.log(
      'Final measurement sessions, figures and paired statistics are complete. Thesis conclusions still require interpretation.',
    );
  } catch (error) {
    state.state = controller.signal.aborted ? 'interrupted' : 'failed';
    state.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    await save();
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      detach: { type: 'boolean' },
      worker: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'npm run benchmark:final -- --out benchmarks/analysis/<fresh-study-directory> [--detach]\nRuns 4500 measurements at 4s, then 4500 at 10s, reports and paired analysis. Requires clean committed sources, PostgreSQL, Python dependencies. Progress: study.json and study.log.',
    );
    return;
  }
  if (!values.out) throw new Error('--out must name a fresh study directory');
  const directory = path.resolve(values.out);
  if (values.worker) {
    await runStudy(directory);
    return;
  }
  await mkdir(path.dirname(directory), { recursive: true });
  await mkdir(directory);
  if (!values.detach) {
    await runStudy(directory);
    return;
  }
  const log = await open(path.join(directory, 'study.log'), 'ax');
  try {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(import.meta.url), '--worker', '--out', directory],
      {
        cwd: root,
        detached: true,
        stdio: ['ignore', log.fd, log.fd],
      },
    );
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    await writeFile(
      path.join(directory, 'launcher.json'),
      JSON.stringify({ pid: child.pid, directory }, null, 2),
    );
    child.unref();
    console.log(
      `Started study PID ${child.pid}. Progress: ${directory}/study.json; log: ${directory}/study.log`,
    );
  } finally {
    await log.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
