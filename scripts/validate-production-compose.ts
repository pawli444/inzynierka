import { spawnSync } from 'node:child_process';
import { validateProductionCompose } from './security/production-compose.ts';

if (process.argv.slice(2).some((arg) => arg !== '--tls'))
  throw new Error('Usage: node --import tsx scripts/validate-production-compose.ts [--tls]');
const tls = process.argv.includes('--tls');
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
    ...(tls ? ['-f', 'docker-compose.tls.yml'] : []),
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
  const issues = validateProductionCompose(JSON.parse(result.stdout), { tls });
  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  } else
    console.log(
      'Production configuration checks passed. Certificate validity and complete live-system tests require separate verification.',
    );
}
