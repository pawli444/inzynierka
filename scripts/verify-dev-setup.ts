import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';

const id = randomUUID();
const name = 'nutriplan-i135-' + id;
const temporary = await mkdtemp(join(tmpdir(), name));
const root = resolve(import.meta.dirname, '..');
const password = randomBytes(32).toString('hex');
const credentials = join(temporary, 'accounts.json');
const envFile = join(temporary, '.env');
const environment: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: 'test',
  DOTENV_CONFIG_PATH: envFile,
  POSTGRES_PASSWORD: password,
  NUTRIPLAN_DEMO_ACCOUNTS_FILE: credentials,
};
for (const key of [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
])
  if (process.env[key]) environment[key] = process.env[key];
function command(
  program: string,
  args: string[],
  extra: NodeJS.ProcessEnv = {},
  allowFailure = false,
) {
  const result = spawnSync(program, args, {
    cwd: root,
    env: { ...environment, ...extra },
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (!allowFailure && (result.status !== 0 || result.error))
    throw new Error(
      `${program} ${args[0]} failed: ${`${result.stdout}\n${result.stderr}\n${result.error ?? ''}`
        .replaceAll(password, '[redacted]')
        .replace(/(?:postgresql?|redis):\/\/[^\s]+/g, '[redacted URL]')
        .replace(/(?:sk_(?:test|live)_|whsec_|gsk_)[A-Za-z0-9]+/g, '[redacted key]')
        .slice(-3500)}`,
    );
  return result;
}
const docker = (args: string[]) => command('docker', args).stdout.trim();
let created = false;
let db: Pool | undefined;
const startedAt = new Date().toISOString();
const started = performance.now();
const checks: string[] = [];
try {
  await writeFile(envFile, '', { mode: 0o600 });
  docker(['image', 'inspect', 'nutriplan-postgres:16-patched']);
  docker([
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'nutriplan.i135=' + id,
    '--memory',
    '1g',
    '--cpus',
    '1',
    '--pids-limit',
    '128',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,size=512m',
    '--mount',
    `type=bind,src=${join(root, 'docker/postgres/init-multiple-dbs.sh')},dst=/docker-entrypoint-initdb.d/10-init-multiple-dbs.sh,readonly`,
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_USER=nutriplan',
    '-e',
    'POSTGRES_PASSWORD=' + password,
    '-e',
    'POSTGRES_DB=postgres',
    '-e',
    'POSTGRES_MULTIPLE_DATABASES=users,menu,recommendations,orders,payments,notifications,delivery',
    'nutriplan-postgres:16-patched',
  ]);
  created = true;
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (
      command(
        'docker',
        ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'nutriplan'],
        {},
        true,
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  assert.ok(ready);
  const mapping = JSON.parse(
    docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', name]),
  );
  assert.equal(mapping['5432/tcp'][0].HostIp, '127.0.0.1');
  environment.POSTGRES_PORT = mapping['5432/tcp'][0].HostPort;
  const run = (
    script: string,
    args: string[] = [],
    extra: NodeJS.ProcessEnv = {},
    allowFailure = false,
  ) =>
    command(
      process.execPath,
      ['--import', 'tsx', 'scripts/' + script, ...args],
      extra,
      allowFailure,
    );
  run('dev-database.ts', ['migrate']);
  checks.push('All seven databases migrated, five Prisma clients generated');
  run('dev-database.ts', ['seed']);
  checks.push('Menu and three demo accounts seeded through the documented helper');
  const databaseUrl = new URL('postgresql://nutriplan@127.0.0.1/users');
  databaseUrl.port = environment.POSTGRES_PORT!;
  databaseUrl.password = password;
  db = new Pool({ connectionString: databaseUrl.toString() });
  const before = (
    await db.query('SELECT id, email, role, "passwordHash", "createdAt" FROM "User" ORDER BY email')
  ).rows;
  assert.equal(before.length, 3);
  assert.deepEqual(before.map((row) => row.role).sort(), ['ADMIN', 'CLIENT', 'COURIER']);
  const stored = JSON.parse(await readFile(credentials, 'utf8')) as {
    accounts: Array<{ password: string }>;
  };
  assert.equal((await stat(credentials)).mode & 0o777, 0o600);
  const repeated = run('dev-database.ts', ['seed']);
  const after = (
    await db.query('SELECT id, email, role, "passwordHash", "createdAt" FROM "User" ORDER BY email')
  ).rows;
  assert.deepEqual(after, before);
  checks.push('Repeated seed preserves users, credentials, roles and creation times');
  for (const account of stored.accounts)
    assert.ok(
      !repeated.stdout.includes(account.password) && !repeated.stderr.includes(account.password),
    );
  checks.push('Credentials remain private (0600) and absent from captured seed output');
  for (const script of ['dev-database.ts', 'demo-accounts.ts'])
    assert.notEqual(run(script, ['migrate'], { NODE_ENV: 'production' }, true).status, 0);
  assert.notEqual(
    run(
      'demo-accounts.ts',
      [],
      { DATABASE_URL: 'postgresql://nutriplan@example.invalid/users' },
      true,
    ).status,
    0,
  );
  checks.push('Production mode and external demo database rejected before connection');
  for (const script of ['dev-database.ts', 'demo-accounts.ts'])
    assert.notEqual(run(script, ['migrate'], { NODE_ENV: '' }, true).status, 0);
  checks.push('Missing environment mode rejected before connection');
  await db.query('UPDATE "User" SET id=$1 WHERE email=$2', [
    randomUUID(),
    'demo-client@nutriplan.local',
  ]);
  assert.notEqual(
    run('demo-accounts.ts', [], { DATABASE_URL: databaseUrl.toString() }, true).status,
    0,
  );
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "User"')).rows[0].n, 3);
  checks.push('Existing account collision rejected without replacing users');
} finally {
  await db?.end();
  if (created) {
    assert.equal(
      docker(['inspect', '--format', '{{index .Config.Labels "nutriplan.i135"}}', name]),
      id,
    );
    docker(['rm', '-f', name]);
  }
  await rm(temporary, { recursive: true, force: true });
}
const report = {
  task: 'I-135',
  scope: 'Local database startup/seed helpers, not a full cold machine or human onboarding test',
  startedAt,
  durationMs: performance.now() - started,
  checks,
  passed: true,
  cleanupComplete: true,
};
const output = join(root, 'testing/reports', `i135-setup-${id}.json`);
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, output }));
