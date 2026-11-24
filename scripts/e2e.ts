import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile, statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sessionImages, verifyApplicationSources } from './e2e/images.ts';

const args = process.argv.slice(2);
if (
  args.some((arg) => !['--stability', '--rehearsal', '--build'].includes(arg)) ||
  (args.includes('--stability') && args.includes('--rehearsal'))
)
  throw new Error('Usage: npm run test:e2e -- [--stability|--rehearsal] [--build]');
const rounds = args.includes('--stability') ? 10 : args.includes('--rehearsal') ? 2 : 1;
const rehearsal = args.includes('--rehearsal');
const build = args.includes('--build');
const release = '2026.11.17-e2e-' + randomUUID().slice(0, 8);
const directory = resolve('testing/e2e-results', new Date().toISOString().replaceAll(':', '-'));
const browserImage =
  'mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579';
let active: ChildProcess | undefined,
  interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    interrupted = true;
    if (active?.pid)
      try {
        process.kill(-active.pid, signal);
      } catch {
        /* Child already exited. */
      }
  });

async function run(command: string, argv: string[], env = process.env, cleanup = false) {
  if (interrupted && !cleanup) throw new Error('E2E interrupted');
  const code = await new Promise<number | null>((done, reject) => {
    const child = spawn(command, argv, { stdio: 'inherit', env, detached: true });
    active = child;
    child.on('error', reject);
    child.on('exit', done);
  });
  active = undefined;
  if (code !== 0) throw new Error(`${command} failed (${code})`);
}

async function space(minimumGiB = 20) {
  // WSL reports ~1TB free even when the physical C: drive is nearly full.
  const path = process.env.WSL_DISTRO_NAME ? '/mnt/c' : '.';
  const disk = await statfs(path);
  const freeGiB = (disk.bavail * disk.bsize) / 1024 ** 3;
  if (freeGiB < minimumGiB)
    throw new Error(
      `E2E needs ${minimumGiB} GiB physical free space; available ${freeGiB.toFixed(1)} GiB`,
    );
  return { path, freeGiB };
}

const beforeSpace = await space(build ? 40 : 20);
const sourceVerification = build
  ? 'built once from this checkout'
  : await verifyApplicationSources();
await mkdir(directory, { recursive: true });
const browserAlreadyPresent =
  spawnSync('docker', ['image', 'inspect', browserImage], { stdio: 'ignore' }).status === 0;
const results: unknown[] = [],
  cleanupErrors: unknown[] = [];
let failure: unknown;
try {
  await run('npm', ['run', 'build:frontend'], {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    VITE_API_URL: '/api/v1',
  });
  await run('docker', ['pull', browserImage]);
  for (let round = 1; round <= rounds; round++) {
    await space();
    const output = resolve(directory, `round-${round}`);
    await mkdir(output);
    console.log(JSON.stringify({ round, rounds, phase: 'fresh Docker stack' }));
    const started = Date.now();
    await run(
      process.execPath,
      [
        '--import',
        'tsx',
        'scripts/security-system-smoke.ts',
        '--e2e',
        ...(build && round === 1 ? ['--build'] : []),
      ],
      {
        ...process.env,
        NUTRIPLAN_E2E_BROWSER_IMAGE: browserImage,
        NUTRIPLAN_E2E_REHEARSAL: String(rehearsal),
        NUTRIPLAN_E2E_OUTPUT: output,
        NUTRIPLAN_SYSTEM_OUTPUT: resolve(output, 'system.json'),
        ...(build ? { NUTRIPLAN_E2E_IMAGE_RELEASE: release } : {}),
      },
    );
    const report = JSON.parse(await readFile(resolve(output, 'system.json'), 'utf8'));
    results.push({
      round,
      passed: report.passed,
      cleanupComplete: report.cleanupComplete,
      durationMs: Date.now() - started,
      project: report.project,
      scenarios: report.scenarios,
    });
    console.log(JSON.stringify({ round, rounds, passed: true, durationMs: Date.now() - started }));
  }
} catch (error) {
  failure = error;
} finally {
  const images = [
    ...(build ? sessionImages(release) : []),
    ...(!browserAlreadyPresent ? [browserImage] : []),
  ];
  for (const image of images) {
    if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0)
      continue;
    try {
      await run('docker', ['image', 'rm', image], process.env, true);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  // User preference: remove regenerable cache, preserve all app data volumes.
  try {
    await run('docker', ['builder', 'prune', '--all', '--force'], process.env, true);
  } catch (error) {
    cleanupErrors.push(error);
  }
}
await writeFile(
  resolve(directory, 'summary.json'),
  JSON.stringify(
    {
      date: new Date().toISOString(),
      passed: !failure && !cleanupErrors.length,
      rounds,
      tests: results.length * 3,
      retries: 0,
      browserImage,
      sourceVerification,
      builds: build ? 1 : 0,
      freshStackEveryRound: true,
      cacheCleanupComplete: cleanupErrors.length === 0,
      browserImagePreserved: browserAlreadyPresent,
      spaceBefore: beforeSpace,
      spaceAfter: await space(0),
      results,
    },
    null,
    2,
  ) + '\n',
);
if (failure || cleanupErrors.length)
  throw new AggregateError(
    [...(failure ? [failure] : []), ...cleanupErrors],
    'E2E failed; cleanup attempted',
  );
console.log(JSON.stringify({ passed: true, tests: 3 * rounds, directory }));
