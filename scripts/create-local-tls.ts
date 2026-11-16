import { spawnSync } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';

if (process.argv.length > 3)
  throw new Error('Usage: node --import tsx scripts/create-local-tls.ts [new-directory]');
const directory = resolve(process.argv[2] ?? '.tls/local');
const proxyImage = 'nutriplan-tls-proxy:1.30.6-patched';
const run = (command: string, args: string[]) => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60000 });
  if (result.error || result.status !== 0)
    throw new Error(
      `Local TLS preparation failed (${command}); existing certificates are never overwritten`,
    );
};
// Fail before creating files if the helper image has not been built.
run('docker', ['image', 'inspect', proxyImage, '--format', '{{.Id}}']);
await mkdir(dirname(directory), { recursive: true });
await mkdir(directory, { mode: 0o755 }); // EEXIST deliberately refuses replacement.
try {
  run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '7',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout',
    join(directory, 'privkey.pem'),
    '-out',
    join(directory, 'fullchain.pem'),
  ]);
  run('docker', [
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    '0:0',
    '-v',
    `${directory}:/certs`,
    '--entrypoint',
    'sh',
    proxyImage,
    '-c',
    'chgrp 101 /certs/privkey.pem && chmod 640 /certs/privkey.pem',
  ]);
  console.log(
    JSON.stringify({
      hostname: 'localhost',
      directory,
      validDays: 7,
      selfSigned: true,
      certificate: 'fullchain.pem',
      privateKey: 'privkey.pem',
    }),
  );
} catch (error) {
  await rm(directory, { recursive: true, force: true });
  throw error;
}
