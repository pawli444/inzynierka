import { config } from 'dotenv';
import { spawnSync } from 'node:child_process';

config({ path: process.env.DOTENV_CONFIG_PATH ?? '.env', quiet: true });
if (!['development', 'test'].includes(process.env.NODE_ENV ?? ''))
  throw new Error('Development database commands are disabled outside development/test');
if (!process.env.POSTGRES_PASSWORD) throw new Error('Generate POSTGRES_PASSWORD in .env first');
const base = new URL('postgresql://nutriplan@127.0.0.1/postgres');
base.port = process.env.POSTGRES_PORT ?? '5432';
base.password = process.env.POSTGRES_PASSWORD;
const url = (database: string) => {
  const result = new URL(base);
  result.pathname = '/' + database;
  return result.toString();
};
const action = process.argv[2];
if (!['migrate', 'seed'].includes(action)) throw new Error('Use dev-database.ts migrate|seed');
function run(command: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    timeout: 300_000,
    env: { ...process.env, ...extra },
  });
  if (result.error || result.status !== 0) throw new Error(`Development ${action} failed`);
}
if (action === 'migrate') {
  run('npm', ['run', 'db:generate', '--workspaces', '--if-present']);
  run(process.execPath, ['--import', 'tsx', 'scripts/migrate-production.ts'], {
    MIGRATION_DATABASE_URL: url('postgres'),
  });
} else {
  run('npm', ['run', 'seed:menu'], { DATABASE_URL: url('menu') });
  run('npm', ['run', 'validate:menu']);
  run(process.execPath, ['--import', 'tsx', 'scripts/demo-accounts.ts'], {
    DATABASE_URL: url('users'),
  });
}
