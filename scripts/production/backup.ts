import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, createReadStream, openSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const databases = [
  'users',
  'menu',
  'orders',
  'recommendations',
  'payments',
  'notifications',
  'delivery',
];
const apps = ['api-gateway', ...databases.map((db) => db + '-service')];
const files = [...databases.map((db) => db + '.dump'), 'redis.rdb'];
export const root = fileURLToPath(new URL('../../', import.meta.url));
export const redisImage =
  'redis:7-alpine@sha256:57e4255cc971b1c8d6f8a6ca283ac01bc3ecdd914273ef6bfaede87aaecd6541';
const projectLabel = 'com.docker.compose.project';
const serviceLabel = 'com.docker.compose.service';

interface Options {
  project: string;
  envFile: string;
  directory: string;
  onTargetCreated?: () => void;
  /** Test instrumentation: capture reference data only after every writer stopped. */
  onApplicationsStopped?: () => void | Promise<void>;
}

export function composeArgs(project: string, envFile: string) {
  return [
    'compose',
    '--project-directory',
    root,
    '-p',
    project,
    '--env-file',
    resolve(envFile),
    '-f',
    'docker-compose.yml',
    '-f',
    'docker-compose.prod.yml',
    '-f',
    'docker-compose.tls.yml',
  ];
}

// Archive bytes go directly between an open file descriptor and Docker's stdout/stdin.
// Compose diagnostics can contain expanded environment values, so errors name only the operation.
const dockerEnvironment: NodeJS.ProcessEnv = { COMPOSE_DISABLE_ENV_FILE: 'true' };
for (const key of [
  'PATH',
  'HOME',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'SSH_AUTH_SOCK',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS',
  'DOCKER_TLS_VERIFY',
  'DOCKER_API_VERSION',
]) {
  if (process.env[key]) dockerEnvironment[key] = process.env[key];
}

export async function docker(
  args: string[],
  operation: string,
  io: { input?: number; output?: number } = {},
): Promise<string> {
  return new Promise((resolveResult, reject) => {
    const child = spawn('docker', args, {
      cwd: root,
      timeout: 10 * 60_000,
      killSignal: 'SIGKILL',
      env: dockerEnvironment,
      stdio: [io.input ?? 'ignore', io.output ?? 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 8_000_000) child.kill('SIGKILL');
    });
    child.on('error', () => reject(new Error('Nie można wykonać: ' + operation)));
    child.on('close', (code, signal) => {
      if (code === 0) resolveResult(output.trim());
      else reject(new Error(operation + ' (' + (signal || 'kod ' + code) + ')'));
    });
  });
}

function lines(value: string) {
  return value ? value.split('\n') : [];
}

async function containerIds(project: string, service?: string, all = false) {
  const args = ['ps', '--no-trunc', '-q', '--filter', 'label=' + projectLabel + '=' + project];
  if (all) args.push('-a');
  if (service) args.push('--filter', 'label=' + serviceLabel + '=' + service);
  return lines(await docker(args, 'Lista kontenerów projektu'));
}

async function ownedStore(project: string, service: 'postgres' | 'redis', all = false) {
  const ids = await containerIds(project, service, all);
  if (ids.length !== 1) throw new Error('Oczekiwano jednego kontenera ' + service);
  const volume = service === 'redis' ? 'redisdata' : 'pgdata';
  const path = service === 'redis' ? '/data' : '/var/lib/postgresql/data';
  const mounts: { Type: string; Name: string; Destination: string }[] = JSON.parse(
    await docker(
      ['inspect', '-f', '{{json .Mounts}}', ids[0]],
      'Sprawdzenie montowania ' + service,
    ),
  );
  if (
    mounts.length !== 1 ||
    mounts[0].Destination !== path ||
    mounts[0].Type !== 'volume' ||
    mounts[0].Name !== project + '_' + volume
  )
    throw new Error('Nieoczekiwany wolumen ' + service);
  const labels = JSON.parse(
    await docker(
      ['volume', 'inspect', '-f', '{{json .Labels}}', mounts[0].Name],
      'Sprawdzenie właściciela wolumenu',
    ),
  );
  if (labels?.[projectLabel] !== project || labels?.['com.docker.compose.volume'] !== volume)
    throw new Error('Inny właściciel wolumenu ' + service);
  return ids[0];
}

async function fingerprint(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || !stat.size) throw new Error('Brak pliku archiwum: ' + basename(path));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: stat.size, sha256: hash.digest('hex') };
}

async function streamFile(
  path: string,
  direction: 'input' | 'output',
  args: string[],
  operation: string,
) {
  const fd = openSync(path, direction === 'output' ? 'wx' : 'r', 0o600);
  try {
    await docker(args, operation, { [direction]: fd });
  } finally {
    closeSync(fd);
  }
}

const redisCli = 'export REDISCLI_AUTH="$REDIS_PASSWORD"; exec redis-cli -e "$@"';

async function restartApplications(running: string[]) {
  const failed = [];
  for (const id of running.reverse()) {
    try {
      await docker(['start', id], 'Wznowienie aplikacji');
    } catch {
      failed.push(id);
    }
  }
  if (failed.length) throw new Error('Ręcznie wznów kontenery: ' + failed.join(' '));
}

async function backup(
  { project, directory, onApplicationsStopped }: Options,
  checkSignal: () => void,
) {
  const pg = await ownedStore(project, 'postgres');
  const redis = await ownedStore(project, 'redis');
  for (const service of ['migrations', 'adminer']) {
    if ((await containerIds(project, service)).length)
      throw new Error('Zatrzymaj ' + service + ' przed backupem.');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(directory, '.incomplete-'));
  try {
    const running = (
      await Promise.all(apps.map((service) => containerIds(project, service)))
    ).flat();
    try {
      checkSignal();
      // Stop the gateway first to drain ingress before stopping consumers and other writers.
      for (const id of running) await docker(['stop', '--time', '30', id], 'Zatrzymanie aplikacji');
      await onApplicationsStopped?.();
      for (const db of databases) {
        checkSignal();
        await streamFile(
          join(work, db + '.dump'),
          'output',
          ['exec', pg, 'pg_dump', '-Fc', '-U', 'nutriplan', '-d', db],
          'pg_dump ' + db,
        );
      }
      checkSignal();
      const result = await docker(
        ['exec', redis, 'sh', '-ec', redisCli, 'redis-cli', 'SAVE'],
        'Zapis migawki Redis',
      );
      if (result !== 'OK') throw new Error('Redis nie potwierdził SAVE.');
      await streamFile(
        join(work, 'redis.rdb'),
        'output',
        ['exec', redis, 'cat', '/data/dump.rdb'],
        'Kopiowanie migawki Redis',
      );
    } finally {
      await restartApplications(running);
    }
    checkSignal();
    const archives = Object.fromEntries(
      await Promise.all(files.map(async (name) => [name, await fingerprint(join(work, name))])),
    );
    const [postgresImageId, redisImageId, postgresVersion, redisVersion] = await Promise.all([
      docker(['inspect', '-f', '{{.Image}}', pg], 'Wersja obrazu PostgreSQL'),
      docker(['inspect', '-f', '{{.Image}}', redis], 'Wersja obrazu Redis'),
      docker(['exec', pg, 'pg_dump', '--version'], 'Wersja PostgreSQL'),
      docker(['exec', redis, 'redis-server', '--version'], 'Wersja Redis'),
    ]);
    const engines = {
      postgres: { imageId: postgresImageId, version: postgresVersion },
      redis: { imageId: redisImageId, version: redisVersion },
    };
    const createdAt = new Date().toISOString();
    await writeFile(
      join(work, 'manifest.json'),
      JSON.stringify(
        { version: 1, sourceProject: project, createdAt, engines, archives },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
    const destination = join(directory, createdAt.replaceAll(':', '-') + '-' + randomUUID());
    await rename(work, destination);
    return destination;
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

async function assertNewProject(project: string) {
  if (!/^nutriplan-restore-[a-z0-9][a-z0-9-]*$/.test(project))
    throw new Error('Cel musi mieć nazwę nutriplan-restore-<nowy-identyfikator>.');
  if ((await containerIds(project, undefined, true)).length)
    throw new Error('Projekt docelowy ma już kontenery.');
  for (const resource of ['network', 'volume']) {
    if (
      await docker(
        [resource, 'ls', '-q', '--filter', 'label=' + projectLabel + '=' + project],
        'Sprawdzenie zasobów celu',
      )
    )
      throw new Error('Projekt docelowy ma już zasoby.');
  }
  const volumes = lines(
    await docker(['volume', 'ls', '--format', '{{.Name}}'], 'Sprawdzenie kolizji nazw'),
  );
  if (volumes.includes(project + '_pgdata') || volumes.includes(project + '_redisdata'))
    throw new Error('Nazwa wolumenu docelowego jest zajęta.');
}

// Redis 7 reads a multipart AOF in preference to dump.rdb when appendonly=yes.
// The base can be a complete RDB. Adding an empty incremental file preserves subsequent writes.
const installRedisSnapshot = `
set -eu
cd /data
umask 077
mkdir .restore
cat > .restore/appendonly.aof.1.base.rdb
redis-check-rdb .restore/appendonly.aof.1.base.rdb >/dev/null
touch .restore/appendonly.aof.1.incr.aof
printf '%s\\n' 'file appendonly.aof.1.base.rdb seq 1 type b' 'file appendonly.aof.1.incr.aof seq 1 type i' > .restore/appendonly.aof.manifest
mv appendonlydir .fresh-aof
mv .restore appendonlydir
ln -f appendonlydir/appendonly.aof.1.base.rdb dump.rdb
rm -r .fresh-aof
`;

async function restore(
  { project, directory, envFile, onTargetCreated }: Options,
  checkSignal: () => void,
) {
  await assertNewProject(project);
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (
    manifest.version !== 1 ||
    typeof manifest.sourceProject !== 'string' ||
    project === manifest.sourceProject
  )
    throw new Error('Nieprawidłowy manifest lub ten sam projekt źródłowy i docelowy.');
  for (const name of files) {
    const entry = manifest.archives?.[name];
    const actual = await fingerprint(join(directory, name));
    if (actual.bytes !== entry?.bytes || actual.sha256 !== entry?.sha256)
      throw new Error('Niezgodna suma lub długość archiwum ' + name);
  }
  const compose = composeArgs(project, envFile);
  checkSignal();
  await docker(
    [...compose, 'create', '--no-build', '--pull', 'never', 'postgres', 'redis'],
    'Utworzenie świeżych kontenerów danych',
  );
  const pg = await ownedStore(project, 'postgres', true);
  const redis = await ownedStore(project, 'redis', true);
  onTargetCreated?.();
  await docker(
    [
      ...compose,
      'up',
      '-d',
      '--no-recreate',
      '--no-build',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '120',
      'postgres',
      'redis',
    ],
    'Uruchomienie świeżych baz',
  );
  for (const db of databases) {
    const result = await docker(
      [
        'exec',
        pg,
        'psql',
        '-XAt',
        '-U',
        'nutriplan',
        '-d',
        db,
        '-c',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'",
      ],
      'Sprawdzenie pustej bazy ' + db,
    );
    if (result !== '0') throw new Error('Baza docelowa zawiera obiekty: ' + db);
  }
  const keys = await docker(
    ['exec', redis, 'sh', '-ec', redisCli, 'redis-cli', 'INFO', 'keyspace'],
    'Sprawdzenie pustego Redis',
  );
  if (keys !== '# Keyspace') throw new Error('Docelowy Redis zawiera dane.');
  for (const db of databases) {
    checkSignal();
    await streamFile(
      join(directory, db + '.dump'),
      'input',
      [
        'exec',
        '-i',
        pg,
        'pg_restore',
        '--exit-on-error',
        '--single-transaction',
        '-U',
        'nutriplan',
        '-d',
        db,
      ],
      'pg_restore ' + db,
    );
  }
  checkSignal();
  const image = await docker(
    ['inspect', '-f', '{{.Image}}', redis],
    'Odczyt identyfikatora obrazu Redis',
  );
  await docker(['stop', redis], 'Zatrzymanie świeżego Redis');
  await streamFile(
    join(directory, 'redis.rdb'),
    'input',
    [
      'run',
      '-i',
      '--rm',
      '--network',
      'none',
      '--user',
      'redis',
      '--mount',
      'type=volume,src=' + project + '_redisdata,dst=/data',
      '--entrypoint',
      'sh',
      image,
      '-ec',
      installRedisSnapshot,
    ],
    'Instalacja RDB jako bazowego AOF',
  );
  await docker(
    [
      ...compose,
      'up',
      '-d',
      '--no-recreate',
      '--no-build',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '120',
      'redis',
    ],
    'Uruchomienie odtworzonego Redis',
  );
  return project;
}

export async function runBackup(action: 'backup' | 'restore', options: Options) {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(options.project))
    throw new Error('Nieprawidłowa nazwa projektu.');
  if (!(await lstat(options.envFile)).isFile()) throw new Error('Wskaż plik środowiska.');
  // The daemon arbitrates the unique name across processes and operators on this Docker host.
  const lock = await docker(
    [
      'create',
      '--pull',
      'never',
      '--network',
      'none',
      '--name',
      'nutriplan-data-lock-' + options.project,
      '--label',
      'nutriplan.backup.lock=' + options.project,
      '--entrypoint',
      '/bin/true',
      redisImage,
    ],
    'Uzyskanie blokady projektu (sprawdź blokadę oraz dostępność obrazu Redis)',
  );
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  function checkSignal() {
    if (cancelled) throw new Error('Operację przerwano.');
  }
  try {
    return await (action === 'backup'
      ? backup(options, checkSignal)
      : restore(options, checkSignal));
  } finally {
    try {
      await docker(['rm', '-v', lock], 'Zwolnienie blokady projektu');
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
}
