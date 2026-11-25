import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

// No host Docker socket, application data, npm cache or source bind mount is shared.
// The privileged helper has a private daemon, network, PID namespace and tmpfs store.
const image =
  'docker:29.1.3-dind@sha256:173f284a4299164772a90f52b373e73e087583c0963f1334c9995f190ef6f3f5';
const id = randomUUID();
const onboarding = process.argv.includes('--onboarding');
if (process.argv.slice(2).some((arg) => arg !== '--onboarding'))
  throw new Error('Use cold-check.ts [--onboarding]');
const name = 'nutriplan-cold-' + id;
const root = resolve(import.meta.dirname, '../..');
const raw = join(root, 'testing/load-results', name);
const output = join(
  root,
  'testing/reports',
  (onboarding ? 'i135-cold-' : 'i130-cold-') + id + '.json',
);
const temporary = await mkdtemp(join(tmpdir(), name));
const log = join(raw, 'bootstrap.log');
await mkdir(raw, { recursive: true });
const logFd = openSync(log, 'wx', 0o600);
const startedAt = new Date().toISOString(),
  startedClock = performance.now();
const dockerEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
for (const key of [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
])
  if (process.env[key]) dockerEnv[key] = process.env[key];
let container: string | undefined,
  network: string | undefined,
  interrupted = false;
let peakStoreBytes = 0,
  peakWorkspaceBytes = 0;
const evidence: Record<string, unknown> = {
  task: onboarding ? 'I-135' : 'I-130',
  startedAt,
  helperImage: image,
};
const failures: string[] = [];
const cleanupFailures: string[] = [];
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => {
    interrupted = true;
  });

function phase(value: string) {
  console.log(JSON.stringify({ fixture: name, phase: value }));
}
function run(args: string[], timeout = 30000, logged = false): Promise<string> {
  return new Promise((resolveRun, reject) => {
    const child = spawn('docker', args, {
      env: dockerEnv,
      cwd: root,
      timeout,
      stdio: ['ignore', logged ? logFd : 'pipe', logged ? logFd : 'pipe'],
    });
    let stdout = '',
      stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolveRun((args[0] === 'logs' ? stdout + stderr : stdout).trim());
      else
        reject(new Error(`Docker ${args[0]} failed (${signal ?? code}): ${stderr.slice(-1000)}`));
    });
  });
}
async function owned() {
  if (!container) throw new Error('Missing cold fixture');
  const inspect = JSON.parse(await run(['inspect', container]))[0];
  if (inspect.Config.Labels['nutriplan.clean'] !== id)
    throw new Error('Cold fixture ownership mismatch');
  return inspect;
}
async function removeOwnedNetwork(networkId: string) {
  const labels = JSON.parse(
    await run(['network', 'inspect', '--format', '{{json .Labels}}', networkId]),
  );
  if (labels['nutriplan.clean'] !== id) throw new Error('Cold network ownership mismatch');
  await run(['network', 'rm', networkId]);
}
async function captureSystemReport() {
  // Docker's archive API does not reliably expose DinD's private tmpfs mounts.
  // Read inside the running namespace instead of docker cp from that mount.
  const contents = await run([
    'exec',
    container!,
    'cat',
    '/workspace/testing/reports/' + (onboarding ? 'i135-inner.json' : 'i130-inner.json'),
  ]);
  const parsed = JSON.parse(contents);
  await writeFile(join(raw, 'system.json'), contents + '\n');
  return parsed;
}
async function monitored(args: string[], operation: string, timeout = 1200000) {
  phase(operation);
  let running = true;
  let optionCount = 0;
  while (['-w', '-e'].includes(args[optionCount])) optionCount += 2;
  const work = run(
    ['exec', ...args.slice(0, optionCount), container!, ...args.slice(optionCount)],
    timeout,
    true,
  ).finally(() => {
    running = false;
  });
  const watcher = (async () => {
    while (running) {
      if (interrupted) throw new Error('Cold test interrupted');
      // df measures this dedicated tmpfs without traversing live overlay mounts.
      const usage = await run(['exec', container!, 'df', '-Pk', '/var/lib/docker'], 10000);
      const used = Number(usage.split('\n').at(-1)!.trim().split(/\s+/)[2]) * 1024;
      if (!Number.isSafeInteger(used) || used < 0)
        throw new Error('Invalid cold store measurement');
      peakStoreBytes = Math.max(peakStoreBytes, used);
      if (used > 5.5 * 1024 ** 3) throw new Error('Cold fixture storage budget exceeded');
      const until = performance.now() + 15000;
      while (running && performance.now() < until)
        await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    }
  })();
  try {
    await Promise.race([work, watcher.then(() => work)]);
    const workspaceBytes =
      Number((await run(['exec', container!, 'du', '-sk', '/workspace'])).split(/\s+/)[0]) * 1024;
    peakWorkspaceBytes = Math.max(peakWorkspaceBytes, workspaceBytes);
    if (workspaceBytes > 2 * 1024 ** 3) throw new Error('Cold workspace storage budget exceeded');
  } finally {
    running = false;
    await watcher.catch(() => {});
  }
}

try {
  const info = JSON.parse(await run(['info', '--format', '{{json .}}']));
  if (info.MemTotal < 12 * 1024 ** 3)
    throw new Error(
      'Cold test requires at least 12 GiB host RAM for its private tmpfs and builders',
    );
  const listed = spawnSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8', maxBuffer: 16000000 },
  );
  if (listed.status !== 0) throw new Error('Cannot export working source files');
  const paths: string[] = [];
  const sourceHash = createHash('sha256');
  for (const path of [...new Set(listed.stdout.split('\0').filter(Boolean))].sort()) {
    const parts = path.split('/');
    if (
      parts.some((part) =>
        [
          '.git',
          'node_modules',
          'dist',
          'coverage',
          'generated',
          '.venv-benchmark',
          '.tls',
          '.observability',
          '.backups',
          '.demo-accounts.json',
        ].includes(part),
      )
    )
      continue;
    if (
      parts.some((part) => part.startsWith('.env')) &&
      !['.env.example', '.env.production.example'].includes(path)
    )
      continue;
    if (/\.(?:pem|key|p12|pfx)$/.test(path)) continue;
    if (!(await lstat(join(root, path))).isFile()) continue;
    paths.push(path);
    sourceHash
      .update(path + '\0')
      .update(await readFile(join(root, path)))
      .update('\0');
  }
  const archive = join(temporary, 'source.tar');
  const exported = spawnSync(
    'tar',
    ['-C', root, '--null', '--verbatim-files-from', '-T', '-', '-cf', archive],
    { input: paths.join('\0') + '\0', timeout: 30000, encoding: 'utf8' },
  );
  if (exported.status !== 0) throw new Error('Cannot export cold source archive');
  evidence.source = {
    files: paths.length,
    sha256: sourceHash.digest('hex'),
    excluded: ['node_modules', 'generated', 'dist', 'private env/certificates', 'host npm cache'],
  };
  phase('starting isolated empty Docker daemon with 7 GiB tmpfs, 10 GiB RAM and 4 CPU limits');
  await run(['pull', image], 180000, true);
  network = await run(['network', 'create', '--label', 'nutriplan.clean=' + id, name]);
  container = await run([
    'create',
    '--name',
    name,
    '--label',
    'nutriplan.clean=' + id,
    '--network',
    network,
    '--privileged',
    '--cgroupns=private',
    '--memory',
    '10g',
    '--memory-swap',
    '10g',
    '--cpus',
    '4',
    '--tmpfs',
    '/var/lib/docker:rw,exec,size=7g,mode=0700',
    '--tmpfs',
    '/workspace:rw,exec,size=2g,mode=0755',
    '--tmpfs',
    '/tmp:rw,size=256m,mode=1777',
    '--env',
    'DOCKER_TLS_CERTDIR=',
    '--entrypoint',
    '/usr/local/bin/dind',
    image,
    'timeout',
    '-s',
    'TERM',
    '-k',
    '30',
    '1500',
    'dockerd',
    '--host=unix:///var/run/docker.sock',
    '--storage-driver=overlay2',
    '--feature=containerd-snapshotter=false',
  ]);
  await run(['start', container]);
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await run(['exec', container, 'docker', 'info'], 3000);
      ready = true;
      break;
    } catch {
      /* bounded daemon boot */
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
  }
  if (!ready) throw new Error('Isolated Docker daemon failed to start');
  const initial = JSON.parse(
    await run(['exec', container, 'docker', 'info', '--format', '{{json .}}']),
  );
  if (
    initial.Images !== 0 ||
    initial.Containers !== 0 ||
    (await run(['exec', container, 'docker', 'volume', 'ls', '-q']))
  )
    throw new Error('Cold daemon already contains resources');
  const inspection = await owned();
  if (
    inspection.Mounts.some(
      (mount: { Destination: string; Type: string }) =>
        mount.Type === 'bind' || mount.Destination === '/var/run/docker.sock',
    )
  )
    throw new Error('Cold fixture unexpectedly shares a host mount');
  evidence.initialDaemon = {
    id: initial.ID,
    version: initial.ServerVersion,
    driver: initial.Driver,
    images: initial.Images,
    containers: initial.Containers,
    volumes: 0,
    hostSocketMounted: false,
  };
  phase('checking nested memory/CPU limits before building applications');
  const quota = await run(
    [
      'exec',
      container,
      'docker',
      'run',
      '--rm',
      '--memory',
      '32m',
      '--cpus',
      '0.5',
      'alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf',
      'cat',
      '/sys/fs/cgroup/memory.max',
      '/sys/fs/cgroup/cpu.max',
    ],
    120000,
  );
  if (quota !== '33554432\n50000 100000') throw new Error('Nested cgroup limits were not applied');
  evidence.nestedQuotaVerified = { memoryBytes: 33554432, cpus: 0.5 };
  await run(['exec', container, 'mkdir', '-p', '/workspace']);
  await run(['cp', archive, container + ':/source.tar']);
  await run(['exec', container, 'tar', '-xf', '/source.tar', '-C', '/workspace']);
  await run(['exec', container, 'rm', '/source.tar']);
  await monitored(
    [
      'apk',
      'add',
      '--no-cache',
      'nodejs',
      'npm',
      ...(onboarding ? ['make', 'openssl', 'git'] : []),
    ],
    'installing clean host prerequisites',
    180000,
  );
  const nodeVersion = await run(['exec', container, 'node', '--version']);
  if (!/^v24\./.test(nodeVersion))
    throw new Error('Cold host prerequisite must be Node 24; got ' + nodeVersion);
  evidence.prerequisites = {
    node: nodeVersion,
    npm: await run(['exec', container, 'npm', '--version']),
    compose: await run(['exec', container, 'docker', 'compose', 'version', '--short']),
  };
  await monitored(
    [
      '-w',
      '/workspace',
      'npm',
      'ci',
      ...(!onboarding ? ['--ignore-scripts'] : []),
      '--no-audit',
      '--no-fund',
    ],
    'npm ci from exported source without host dependencies',
    300000,
  );
  await run([
    'exec',
    '-w',
    '/workspace',
    container,
    'node',
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    "await import('./scripts/production/image-size.ts')",
  ]);
  await monitored(
    [
      '-w',
      '/workspace',
      '-e',
      'DOCKER_BUILDKIT=0',
      '-e',
      'COMPOSE_PARALLEL_LIMIT=1',
      '-e',
      'NUTRIPLAN_SYSTEM_OUTPUT=/workspace/testing/reports/i130-inner.json',
      ...(onboarding ? ['-e', 'NUTRIPLAN_README_FIXTURE=isolated-cold-daemon'] : []),
      'node',
      '--import',
      'tsx',
      ...(onboarding
        ? ['scripts/verify-readme-start.ts']
        : ['scripts/security-system-smoke.ts', '--production', '--build']),
    ],
    onboarding
      ? 'cold README make up, seed, three logins, mock checkout and frontend'
      : 'cold production build, HTTPS journey and restore',
  );
  const system = await captureSystemReport();
  if (!system.passed || !system.cleanupComplete)
    throw new Error('Missing cold production success/cleanup proof');
  evidence.system = system;
  evidence.remainingInnerContainers = await run(['exec', container, 'docker', 'ps', '-aq']);
  evidence.remainingInnerVolumes = await run(['exec', container, 'docker', 'volume', 'ls', '-q']);
  if (evidence.remainingInnerContainers || evidence.remainingInnerVolumes)
    throw new Error('Inner system resources were not cleaned');
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  if (container) {
    try {
      evidence.system = await captureSystemReport();
    } catch {
      /* failure may precede the inner report */
    }
    try {
      evidence.helperState = JSON.parse(
        await run(['inspect', '--format', '{{json .State}}', container]),
      );
    } catch {
      /* retain primary error */
    }
    try {
      evidence.daemonLog = (await run(['logs', '--tail', '25', container])).slice(-6000);
    } catch {
      /* daemon may be unavailable */
    }
  }
} finally {
  if (container) {
    try {
      await owned();
      await run(['rm', '-f', '-v', container]);
    } catch (error) {
      failures.push(String(error));
      cleanupFailures.push(String(error));
    }
  }
  if (network) {
    try {
      await removeOwnedNetwork(network);
    } catch (error) {
      failures.push(String(error));
      cleanupFailures.push(String(error));
    }
  }
  try {
    await rm(temporary, { recursive: true, force: true });
  } catch (error) {
    failures.push(String(error));
    cleanupFailures.push(String(error));
  }
  closeSync(logFd);
}
await mkdir(resolve(output, '..'), { recursive: true });
await writeFile(
  output,
  JSON.stringify(
    {
      ...evidence,
      finishedAt: new Date().toISOString(),
      elapsedMs: Math.round(performance.now() - startedClock),
      peakStoreBytes,
      peakWorkspaceBytes,
      scope:
        'Fresh privileged Linux container with a separate initially empty Docker daemon, exported working sources, no host dependencies/cache/secrets. Shares the host kernel; not a separate VM or public deployment.',
      cleanupComplete: cleanupFailures.length === 0,
      cleanupFailures,
      passed: failures.length === 0,
      failures,
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log(JSON.stringify({ passed: failures.length === 0, output }));
if (failures.length) throw new Error(failures.join('\n'));
