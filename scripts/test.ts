import { randomUUID, randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, mkdir, chmod, cp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  summarizeApiCoverage,
  type ApiRoute,
  type ApiWitness,
} from '../libs/testing/src/http-coverage.ts';

const integration = process.argv.includes('--integration');
const args = process.argv.slice(2).filter((arg) => arg !== '--integration');
const explicitSeed =
  args.find((arg) => arg.startsWith('--seed='))?.slice(7) ??
  (args.includes('--seed') ? args[args.indexOf('--seed') + 1] : undefined);
const seed = explicitSeed === undefined ? randomInt(-2147483648, 2147483648) : Number(explicitSeed);
if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647)
  throw new Error('Jest seed must be a signed 32-bit integer');
if (explicitSeed === undefined) args.push(`--seed=${seed}`);
const commandStartedAt = Date.now();
const project = `nutriplan-tests-${randomUUID().slice(0, 8)}`;
const directory = await mkdtemp(join(tmpdir(), project));
const envFile = join(directory, 'fixture.env');
const output = resolve(process.env.NUTRIPLAN_TEST_OUTPUT ?? `testing/reports/${project}.json`);
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TEST_RUN_ID: project,
};
for (const key of [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
])
  if (process.env[key]) env[key] = process.env[key];
function run(command: string, argv: string[], allowed = [0], timeout = 300000) {
  const result = spawnSync(command, argv, {
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || !allowed.includes(result.status ?? -1))
    throw new Error(
      `${command} ${argv[0] ?? ''} failed (${result.status}): ${(result.stderr || String(result.error)).slice(-5000)}`,
    );
  return result;
}
const compose = (argv: string[], allowed?: number[], timeout?: number) =>
  run(
    'docker',
    [
      'compose',
      '--env-file',
      envFile,
      '-p',
      project,
      '-f',
      'docker-compose.test.yml',
      '-f',
      'docker-compose.test.offline.yml',
      ...argv,
    ],
    allowed,
    timeout,
  );
let report: Record<string, unknown> | undefined;
const failures: unknown[] = [];
let started = false;
try {
  const resultsDirectory = join(directory, 'results');
  await mkdir(resultsDirectory);
  // The private parent is 0700; the container's node UID may differ from the host's.
  await chmod(resultsDirectory, 0o1777);
  await writeFile(envFile, `TEST_RUN_ID=${project}\nTEST_RESULTS_DIR=${resultsDirectory}\n`, {
    mode: 0o600,
  });
  console.log('Building test dependencies; runtime will have no Internet access.');
  compose(['build', 'runner'], [0], 1200000);
  console.log('Starting private PostgreSQL, Redis and SMTP; no ports are published.');
  started = true;
  compose(['up', '-d', '--wait', 'test-network', 'postgres-test', 'redis-test', 'mailhog-test']);
  const container = compose(['ps', '-q', 'test-network']).stdout.trim();
  const networkIds = Object.keys(
    JSON.parse(
      run('docker', ['inspect', container, '--format', '{{json .NetworkSettings.Networks}}'])
        .stdout,
    ),
  );
  if (
    !networkIds.length ||
    !networkIds.every(
      (name) =>
        run('docker', ['network', 'inspect', name, '--format', '{{.Internal}}']).stdout.trim() ===
        'true',
    )
  )
    throw new Error('Test network must have no public egress');
  compose([
    'exec',
    '-T',
    'test-network',
    'node',
    '-e',
    "const s=require('node:net').connect({host:'1.1.1.1',port:443});s.on('connect',()=>{s.destroy();process.exit(1)});s.on('error',()=>process.exit(0));s.setTimeout(1500,()=>{s.destroy();process.exit(0)})",
  ]);
  const startedAt = Date.now();
  console.log(`Running randomized Jest suites without Internet access (seed ${seed}).`);
  const result = compose(
    [
      'run',
      '--name',
      `${project}-runner`,
      '--no-deps',
      'runner',
      'node',
      '--import',
      'tsx',
      'scripts/testing/run.ts',
      ...(integration ? ['--testPathPatterns=\\.integration\\.test\\.ts$'] : []),
      ...args,
    ],
    [0, 1],
    300000,
  );
  console.log(result.stdout);
  console.error(result.stderr);
  const data = JSON.parse(await readFile(join(directory, 'results', 'jest-results.json'), 'utf8'));
  let coverage;
  if (args.includes('--coverage')) {
    const source = join(directory, 'results', 'coverage');
    coverage = JSON.parse(await readFile(join(source, 'coverage-summary.json'), 'utf8')).total;
    await cp(source, resolve('coverage'), { recursive: true });
  }
  let apiCoverage;
  if (args.includes('--api-coverage')) {
    const routes = JSON.parse(
      await readFile(join(directory, 'results', 'api-inventory.json'), 'utf8'),
    ) as ApiRoute[];
    const witnesses: ApiWitness[] = [];
    for (const file of await readdir(join(directory, 'results', 'api')))
      witnesses.push(
        ...(JSON.parse(
          await readFile(join(directory, 'results', 'api', file), 'utf8'),
        ) as ApiWitness[]),
      );
    apiCoverage = summarizeApiCoverage(routes, witnesses);
    console.log(
      JSON.stringify({
        apiComplete: apiCoverage.complete,
        total: apiCoverage.total,
        missingPositive: apiCoverage.missingPositive,
        missingNegative: apiCoverage.missingNegative,
        malformedErrors: apiCoverage.malformedErrors.length,
      }),
    );
  }
  report = {
    date: new Date().toISOString(),
    scope: integration ? 'integration' : 'unit-and-integration',
    seed,
    setupDurationMs: startedAt - commandStartedAt,
    durationMs: Date.now() - startedAt,
    passed: data.success && result.status === 0 && (!apiCoverage || apiCoverage.passed),
    ...(coverage ? { coverage } : {}),
    ...(apiCoverage ? { apiCoverage } : {}),
    suites: {
      passed: data.numPassedTestSuites,
      failed: data.numFailedTestSuites,
      total: data.numTotalTestSuites,
    },
    tests: {
      passed: data.numPassedTests,
      failed: data.numFailedTests,
      pending: data.numPendingTests,
      total: data.numTotalTests,
    },
    internalNetworkVerified: true,
    outboundTcpBlocked: true,
    projects: [
      ...new Set(
        data.testResults.map(
          (test: { name: string }) => test.name.match(/\/(services|libs|templates)\/([^/]+)/)?.[0],
        ),
      ),
    ],
    failures: data.testResults
      .filter((test: { status: string }) => test.status !== 'passed')
      .map((test: { name: string }) => test.name),
  };
  if (!report.passed) failures.push(new Error('Test suite failed; see Jest output'));
} catch (error) {
  failures.push(error);
} finally {
  if (started)
    try {
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
    } catch (error) {
      failures.push(error);
    }
  // Build caches remain reusable; this run's image tag and temporary files are owned.
  try {
    run('docker', ['image', 'rm', `nutriplan-test-runner:${project}`]);
  } catch (error) {
    failures.push(error);
  }
  await rm(directory, { recursive: true, force: true });
}
if (report) {
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(
    output,
    JSON.stringify(
      {
        ...report,
        cleanupComplete: !failures.some(
          (error) =>
            !(error instanceof Error) || error.message !== 'Test suite failed; see Jest output',
        ),
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  console.log(`Test report: ${output}`);
}
if (failures.length)
  throw new AggregateError(failures, 'Isolated tests failed; owned resources cleanup attempted');
