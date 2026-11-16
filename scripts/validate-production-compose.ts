import { spawnSync } from 'node:child_process';
import { validateProductionCompose } from './security/production-compose.ts';

const result = spawnSync(
  'docker',
  [
    'compose',
    '--env-file',
    process.env.NUTRIPLAN_PRODUCTION_ENV_FILE ?? '.env.production',
    '-f',
    'docker-compose.yml',
    '-f',
    'docker-compose.prod.yml',
    'config',
    '--format',
    'json',
  ],
  { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 30000 },
);
if (result.error || result.status !== 0) {
  console.error(
    'Production Compose could not be rendered. Check the env file and Docker Compose version.',
  );
  process.exitCode = 1;
} else {
  const issues = validateProductionCompose(JSON.parse(result.stdout));
  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  } else
    console.log(
      'Production configuration checks passed (networking, limits, image tags, environment). TLS and live-system tests remain pending.',
    );
}
