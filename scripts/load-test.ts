import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { mkdir, writeFile, readFile, statfs, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { verifyApplicationSources } from './e2e/images.ts';

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'smoke' },
    vus: { type: 'string', default: '1' },
    cache: { type: 'string', default: 'cold' },
    build: { type: 'boolean', default: false },
    verify: { type: 'boolean', default: false },
    trace: { type: 'boolean', default: false },
    observability: { type: 'boolean', default: false },
    output: { type: 'string' },
  },
});
if (
  !['smoke', 'load', 'generate', 'stress', 'spike'].includes(values.scenario!) ||
  !['1', '2', '4'].includes(values.vus!) ||
  !['cold', 'warm'].includes(values.cache!)
)
  throw new Error(
    'Usage: npm run test:load -- --scenario smoke|load|generate|stress|spike [--vus 1|2|4] [--cache cold|warm] [--build] [--trace] [--verify] [--observability] [--output testing/load-results/NAME]',
  );
if (values.observability && (values.scenario !== 'smoke' || values.verify))
  throw new Error('--observability requires the full smoke profile without --verify');
const baseDirectory = resolve('testing/load-results');
const directory = values.output
  ? resolve(values.output)
  : resolve(baseDirectory, new Date().toISOString().replaceAll(':', '-'));
if (!directory.startsWith(baseDirectory + '/'))
  throw new Error('Output must be inside testing/load-results');
const image =
  'grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276';
const diskPath = process.env.WSL_DISTRO_NAME ? '/mnt/c' : '.';
const disk = await statfs(diskPath),
  freeGiB = (disk.bavail * disk.bsize) / 1024 ** 3;
if (freeGiB < (values.build ? 40 : 20))
  throw new Error(`Not enough physical disk space: ${freeGiB.toFixed(1)} GiB`);
const sources = values.build ? 'build in isolated Compose' : await verifyApplicationSources();
await mkdir(resolve(directory, '..'), { recursive: true });
await mkdir(directory);
let childPid: number | undefined,
  interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    interrupted = true;
    if (childPid)
      try {
        process.kill(-childPid, signal);
      } catch {
        /* Exited. */
      }
  });
async function run(command: string, args: string[], env = process.env, cleanup = false) {
  if (interrupted && !cleanup) throw new Error('Load test interrupted');
  const code = await new Promise<number | null>((done, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env, detached: true });
    childPid = child.pid;
    child.on('error', reject);
    child.on('exit', done);
  });
  childPid = undefined;
  if (code !== 0) throw new Error(`${command} exited ${code}`);
}
const imageExisted =
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const errors: unknown[] = [];
try {
  await run('docker', ['pull', image]);
  await run(
    process.execPath,
    [
      '--import',
      'tsx',
      'scripts/security-system-smoke.ts',
      '--load',
      ...(values.build ? ['--build'] : []),
    ],
    {
      ...process.env,
      NUTRIPLAN_LOAD_OUTPUT: directory,
      NUTRIPLAN_LOAD_IMAGE: image,
      NUTRIPLAN_LOAD_SCENARIO: values.scenario,
      NUTRIPLAN_LOAD_VUS: values.vus,
      NUTRIPLAN_LOAD_CACHE: values.cache,
      NUTRIPLAN_LOAD_VERIFY: String(values.verify),
      NUTRIPLAN_LOAD_TRACE: String(values.trace),
      NUTRIPLAN_LOAD_OBSERVABILITY: String(values.observability),
      NUTRIPLAN_SYSTEM_OUTPUT: resolve(directory, 'system.json'),
    },
  );
} catch (error) {
  errors.push(error);
} finally {
  if (!imageExisted)
    try {
      await run('docker', ['image', 'rm', image], process.env, true);
    } catch (error) {
      errors.push(error);
    }
  try {
    await run('docker', ['builder', 'prune', '--all', '--force'], process.env, true);
  } catch (error) {
    errors.push(error);
  }
  try {
    await run('docker', ['image', 'prune', '--force'], process.env, true);
  } catch (error) {
    errors.push(error);
  }
}
const summaryExists = await access(resolve(directory, 'summary.json')).then(
  () => true,
  () => false,
);
try {
  if (!summaryExists) {
    if (!errors.length) throw new Error('k6 did not write summary.json');
  } else
    await run(
      resolve('.venv-benchmark/bin/python'),
      ['scripts/plot-load-results.py', directory],
      process.env,
      true,
    );
} catch (error) {
  errors.push(error);
}
await writeFile(
  resolve(directory, 'runner.json'),
  JSON.stringify(
    {
      date: new Date().toISOString(),
      passed: errors.length === 0,
      errors: errors.map((error) => (error instanceof Error ? error.message : String(error))),
      scenario: values.scenario,
      verificationOnly: values.verify,
      trace: values.trace,
      observability: values.observability,
      sources,
      image,
      sourceCommand: `npm run test:load -- --scenario ${values.scenario} --vus ${values.vus} --cache ${values.cache}${values.verify ? ' --verify' : ''}${values.build ? ' --build' : ''}${values.trace ? ' --trace' : ''}${values.observability ? ' --observability' : ''} --output ${directory}`,
      summaryAvailable: await readFile(resolve(directory, 'summary.json'), 'utf8').then(
        () => true,
        () => false,
      ),
      diskPath,
      physicalFreeGiBBefore: freeGiB,
      cleanupAttempted: true,
      providerKeysRequired: false,
      ciEnabled: false,
    },
    null,
    2,
  ) + '\n',
);
if (errors.length)
  throw new AggregateError(errors, `Load test failed; results kept at ${directory}`);
console.log(JSON.stringify({ passed: true, directory }));
