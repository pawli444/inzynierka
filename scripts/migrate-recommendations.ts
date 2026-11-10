import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { benchmarkDatabaseUrl } from './benchmark-database.ts';

const result = spawnSync(
  'npm',
  ['run', 'db:migrate', '--workspace=@nutriplan/recommendations-service'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: benchmarkDatabaseUrl(process.env, process.argv.includes('--test')),
    },
  },
);
process.exitCode = result.status ?? 1;
