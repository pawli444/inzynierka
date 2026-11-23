import { readFile, writeFile, mkdir, chmod, access, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

// The source and generated secrets are never printed. Directory permissions protect host access.
const env = parse(await readFile('.env'));
if (!env.SERVICE_TOKEN || env.SERVICE_TOKEN.length < 32)
  throw new Error('Set a SERVICE_TOKEN of at least 32 characters in .env first');
const directory = resolve('.observability');
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
const staging = resolve(directory, '.service-token-' + randomBytes(8).toString('hex'));
await writeFile(staging, env.SERVICE_TOKEN, { flag: 'wx', mode: 0o600 });
// Compose mounts individual files; container users need read permission, the host directory is 0700.
await chmod(staging, 0o444);
await rename(staging, resolve(directory, 'service-token'));
const password = resolve(directory, 'grafana-password');
if (
  !(await access(password).then(
    () => true,
    () => false,
  ))
)
  await writeFile(password, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o444 });
await chmod(password, 0o444);
console.log(
  'Monitoring configured. Grafana login: admin; password file: .observability/grafana-password',
);
console.log('Start: docker compose --profile observability up -d prometheus grafana');
