import 'dotenv/config';
import { spawnSync } from 'node:child_process';
const test = process.argv.includes('--test');
const url = new URL('postgresql://nutriplan@127.0.0.1');
url.port = test
  ? (process.env.TEST_POSTGRES_PORT ?? '5433')
  : (process.env.POSTGRES_PORT ?? '5432');
url.pathname = test ? '/nutriplan_test' : '/users';
const password = test
  ? (process.env.TEST_POSTGRES_PASSWORD ?? 'test-only-password')
  : process.env.POSTGRES_PASSWORD;
if (!password) throw new Error('POSTGRES_PASSWORD is missing from .env');
url.password = password;
const result = spawnSync('npm', ['run', 'db:migrate', '--workspace=@nutriplan/users-service'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: test ? (process.env.TEST_DATABASE_URL ?? url.toString()) : url.toString(),
  },
});
process.exit(result.status ?? 1);
