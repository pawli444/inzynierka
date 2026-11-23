import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeArgs, databases, docker, redisImage, root, runBackup } from './backup.ts';

const nonce = randomUUID().slice(0, 12);
const source = 'nutriplan-backup-test-' + nonce;
const target = 'nutriplan-restore-' + nonce;
const release = 'backup-test-' + nonce;
const pgImage = 'nutriplan-postgres:16-' + release;
const work = await mkdtemp(join(tmpdir(), source + '-'));
const envFile = join(work, 'fixture.env');
const store = join(work, 'archives');
const reportPath = process.argv[2];
const fixtureApps: string[] = [];
const projectsCreated: string[] = [];
let imageCreated = false;
let report;
const started = new Date();
const pg = (project: string, db: string, sql: string) =>
  docker(
    [
      ...composeArgs(project, envFile),
      'exec',
      '-T',
      'postgres',
      'psql',
      '-XAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'nutriplan',
      '-d',
      db,
      '-c',
      sql,
    ],
    'Zapytanie próbne PostgreSQL',
  );
const redis = (project: string, ...args: string[]) =>
  docker(
    [
      ...composeArgs(project, envFile),
      'exec',
      '-T',
      'redis',
      'sh',
      '-ec',
      'export REDISCLI_AUTH="$REDIS_PASSWORD"; exec redis-cli -e --raw "$@"',
      'redis-cli',
      ...args,
    ],
    'Zapytanie próbne Redis',
  );

try {
  // Use the production initializer and a local PostgreSQL 16 image without rebuilding Go.
  const buildFile = join(work, 'Dockerfile');
  await writeFile(
    buildFile,
    'FROM nutriplan-postgres:16-patched\nCOPY init-multiple-dbs.sh /docker-entrypoint-initdb.d/10-init-multiple-dbs.sh\n',
  );
  const fd = openSync(buildFile, 'r');
  try {
    await docker(
      ['build', '--pull=false', '-f', '-', '-t', pgImage, 'docker/postgres'],
      'Budowa testowego PostgreSQL',
      { input: fd },
    );
  } finally {
    closeSync(fd);
  }
  imageCreated = true;
  await writeFile(
    envFile,
    [
      ...['POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'JWT_SECRET', 'SERVICE_TOKEN'].map(
        (name) => name + '=' + randomUUID().replaceAll('-', ''),
      ),
      'NUTRIPLAN_RELEASE=' + release,
      'TLS_SERVER_NAME=localhost',
      'TLS_CERTS_DIR=' + work,
      'PRODUCTION_ALLOWED_ORIGINS=https://localhost',
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  for (const project of [source, target]) {
    assert.equal(
      await docker(
        ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project],
        'Sprawdzenie izolacji',
      ),
      '',
    );
    assert.equal(
      await docker(
        ['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project],
        'Sprawdzenie izolacji wolumenów',
      ),
      '',
    );
  }
  projectsCreated.push(source);
  await docker(
    [
      ...composeArgs(source, envFile),
      'up',
      '-d',
      '--no-deps',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '120',
      'postgres',
      'redis',
    ],
    'Uruchomienie zestawu źródłowego',
  );
  for (const db of databases)
    await pg(
      source,
      db,
      "CREATE TABLE backup_probe(id integer PRIMARY KEY, value text NOT NULL); INSERT INTO backup_probe VALUES (1, '" +
        db +
        '-' +
        nonce +
        "')",
    );
  assert.equal(await redis(source, 'XADD', 'events', '1-0', 'case', nonce), '1-0');
  assert.equal(await redis(source, 'XGROUP', 'CREATE', 'events', 'workers', '0'), 'OK');
  assert.match(
    await redis(source, 'XREADGROUP', 'GROUP', 'workers', 'worker-a', 'STREAMS', 'events', '>'),
    /1-0/,
  );
  await redis(source, '-n', '2', 'SET', 'expiring', nonce, 'EX', '3600');
  for (const service of ['api-gateway', 'orders-service']) {
    const id = await docker(
      [
        'create',
        '--network',
        'none',
        '--label',
        'com.docker.compose.project=' + source,
        '--label',
        'com.docker.compose.service=' + service,
        redisImage,
      ],
      'Przygotowanie kontenera testowego ' + service,
    );
    fixtureApps.push(id);
  }
  await docker(['start', fixtureApps[0]], 'Uruchomienie jednego z dwóch kontenerów aplikacyjnych');
  const runningSince = (id: string) =>
    docker(['inspect', '-f', '{{.State.StartedAt}}', id], 'Sprawdzenie wznowienia kontenera');
  const originalStart = await runningSince(fixtureApps[0]);

  await pg(source, 'postgres', 'ALTER DATABASE users RENAME TO users_offline');
  let snapshotHookRan = false;
  await assert.rejects(
    runBackup('backup', {
      project: source,
      envFile,
      directory: store,
      onApplicationsStopped: async () => {
        for (const app of fixtureApps)
          assert.equal(
            await docker(
              ['inspect', '-f', '{{.State.Running}}', app],
              'Sprawdzenie wyciszenia przed migawką',
            ),
            'false',
          );
        snapshotHookRan = true;
      },
    }),
    /pg_dump users/,
  );
  assert.equal(snapshotHookRan, true);
  assert.deepEqual(await readdir(store), []);
  assert.notEqual(await runningSince(fixtureApps[0]), originalStart);
  assert.equal(
    await docker(
      ['inspect', '-f', '{{.State.Running}}', fixtureApps[0]],
      'Wznowienie po błędzie zrzutu',
    ),
    'true',
  );
  await pg(source, 'postgres', 'ALTER DATABASE users_offline RENAME TO users');
  const beforeSuccessfulBackup = await runningSince(fixtureApps[0]);
  const result = await promisify(execFile)(
    process.execPath,
    [
      'scripts/production-backup.ts',
      'backup',
      '--project',
      source,
      '--env-file',
      envFile,
      '--directory',
      store,
    ],
    { cwd: root, timeout: 120_000 },
  );
  const snapshot = result.stdout.trim();
  const manifestPath = join(snapshot, 'manifest.json');
  const manifestText = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  assert.equal(Object.keys(manifest.archives).length, 8);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o700);
  for (const name of ['manifest.json', ...Object.keys(manifest.archives)]) {
    assert.equal((await stat(join(snapshot, name))).mode & 0o777, 0o600);
  }
  assert.notEqual(await runningSince(fixtureApps[0]), beforeSuccessfulBackup);
  assert.equal(
    await docker(
      ['inspect', '-f', '{{.State.Running}}', fixtureApps[0]],
      'Stan wznowionego kontenera',
    ),
    'true',
  );
  assert.equal(
    await docker(
      ['inspect', '-f', '{{.State.Running}}', fixtureApps[1]],
      'Stan wyłączonego kontenera',
    ),
    'false',
  );
  await assert.rejects(
    runBackup('restore', { project: source, envFile, directory: snapshot }),
    /nutriplan-restore/,
  );

  manifest.archives['users.dump'].sha256 = '0'.repeat(64);
  await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(
    runBackup('restore', { project: target, envFile, directory: snapshot }),
    /Niezgodna suma/,
  );
  assert.equal(
    await docker(
      ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + target],
      'Brak kontenerów po odrzuceniu sumy',
    ),
    '',
  );
  await writeFile(manifestPath, manifestText);
  await runBackup('restore', {
    project: target,
    envFile,
    directory: snapshot,
    onTargetCreated: () => {
      projectsCreated.push(target);
    },
  });
  await assert.rejects(
    runBackup('restore', { project: target, envFile, directory: snapshot }),
    /ma już kontenery/,
  );
  for (const db of databases)
    assert.equal(
      await pg(target, db, 'SELECT value FROM backup_probe WHERE id=1'),
      db + '-' + nonce,
    );
  assert.equal(await redis(target, 'XRANGE', 'events', '-', '+'), '1-0\ncase\n' + nonce);
  assert.equal(await redis(target, 'XPENDING', 'events', 'workers'), '1\n1-0\n1-0\nworker-a\n1');
  assert.equal(await redis(target, '-n', '2', 'GET', 'expiring'), nonce);
  const ttl = Number(await redis(target, '-n', '2', 'TTL', 'expiring'));
  assert.ok(ttl > 0 && ttl <= 3600);
  assert.equal(await redis(target, 'XACK', 'events', 'workers', '1-0'), '1');
  await docker([...composeArgs(target, envFile), 'restart', 'redis'], 'Ponowny start z AOF');
  await docker(
    [
      ...composeArgs(target, envFile),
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
    'Gotowość po restarcie',
  );
  assert.equal((await redis(target, 'XPENDING', 'events', 'workers')).split('\n')[0], '0');
  assert.equal(await redis(target, 'XLEN', 'events'), '1');
  report = {
    issue: 'I-130',
    test: 'scripts/production/test-backup.ts',
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    postgres: {
      imageBase: 'nutriplan-postgres:16-patched',
      archiveFormat: 'custom',
      databasesCompared: databases,
    },
    redis: {
      image: redisImage,
      streamPayloadCompared: true,
      consumerGroup: 'workers',
      pendingEntryCompared: true,
      ttlPreservedInDatabase2: true,
      acknowledgementPersistedAcrossRestart: true,
    },
    controls: {
      sourceRunningSetRestored: true,
      sourceResumedAndPartialArchiveRemovedAfterFailedDump: true,
      operatorCliTested: true,
      snapshotHookRunsWithApplicationsStopped: true,
      archiveModesVerified: true,
      sourceRestoreRejected: true,
      modifiedManifestRejectedBeforeCreatingContainers: true,
      existingTargetRejected: true,
    },
    scope:
      'Dwa izolowane projekty, syntetyczne dane w rzeczywistym PostgreSQL i Redis. Cykl stop/start sprawdzony z dwoma kontenerami zastępującymi aplikacje.',
  };
} finally {
  for (const id of fixtureApps) await docker(['rm', '-fv', id], 'Sprzątanie kontenera testowego');
  for (const project of projectsCreated.reverse()) {
    await docker(
      [...composeArgs(project, envFile), 'down', '-v'],
      'Sprzątanie projektu ' + project,
    );
    assert.equal(
      await docker(
        ['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project],
        'Sprawdzenie usunięcia wolumenów',
      ),
      '',
    );
  }
  if (imageCreated) await docker(['image', 'rm', pgImage], 'Sprzątanie testowego tagu obrazu');
  await rm(work, { recursive: true, force: true });
}
if (reportPath) await writeFile(join(root, reportPath), JSON.stringify(report, null, 2) + '\n');
console.log(
  'PASS: siedem baz PostgreSQL, Redis Streams/PEL, trwałość AOF, ograniczenia odtwarzania i stan źródła.',
);
