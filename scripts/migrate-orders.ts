import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { ordersDatabaseUrl } from './orders-database.ts';

const result = spawnSync('npm', ['run', 'db:migrate', '--workspace=@nutriplan/orders-service'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: ordersDatabaseUrl(process.env, process.argv.includes('--test')),
  },
});
process.exitCode = result.status ?? 1;
