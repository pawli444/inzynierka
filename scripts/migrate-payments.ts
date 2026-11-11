import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { paymentsDatabaseUrl } from './payments-database.ts';

const result = spawnSync('npm', ['run', 'db:migrate', '--workspace=@nutriplan/payments-service'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: paymentsDatabaseUrl(process.env, process.argv.includes('--test')),
  },
});
process.exitCode = result.status ?? 1;
