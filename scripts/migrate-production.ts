import { spawnSync } from 'node:child_process';
import { Pool } from 'pg';
import { migrateNotifications } from '../services/notifications-service/src/database.ts';
import { migrateDelivery } from '../services/delivery-service/src/database.ts';

const raw = process.env.MIGRATION_DATABASE_URL;
if (!raw) throw new Error('MIGRATION_DATABASE_URL is required');
let base: URL;
try {
  base = new URL(raw);
} catch {
  throw new Error('Invalid migration database URL; credentials are omitted');
}
if (!['postgres:', 'postgresql:'].includes(base.protocol) || base.search || base.hash)
  throw new Error('Migration URL must be PostgreSQL without query parameters');
const databaseUrl = (name: string) => {
  const url = new URL(base);
  url.pathname = '/' + name;
  return url.toString();
};
for (const name of ['users', 'menu', 'recommendations', 'orders', 'payments']) {
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/prisma/build/index.js',
      'migrate',
      'deploy',
      '--config',
      `services/${name}-service/prisma.config.ts`,
    ],
    {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, DATABASE_URL: databaseUrl(name) },
    },
  );
  if (result.error || result.status !== 0) {
    const code =
      `${result.stdout ?? ''}\n${result.stderr ?? ''}`.match(/\bP\d{4}\b/)?.[0] ??
      'migration-command-failed';
    throw new Error(`Migration failed for ${name} (${code}); credentials are omitted`);
  }
  console.log(JSON.stringify({ database: name, migrated: true }));
}
for (const [name, migrate] of [
  ['notifications', migrateNotifications],
  ['delivery', migrateDelivery],
] as const) {
  const db = new Pool({ connectionString: databaseUrl(name) });
  try {
    await migrate(db);
    console.log(JSON.stringify({ database: name, migrated: true }));
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const code =
      typeof rawCode === 'string' && /^[A-Z0-9_]{2,32}$/.test(rawCode) ? rawCode : 'unknown';
    throw new Error(`Migration failed for ${name} (${code}); credentials are omitted`);
  } finally {
    await db.end();
  }
}
