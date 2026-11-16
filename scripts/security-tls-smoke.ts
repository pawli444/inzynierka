import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const nginxImage = 'nutriplan-tls-proxy:1.30.6-patched';
const runId = `nutriplan-tls-${randomUUID().slice(0, 8)}`;
const temporary = await mkdtemp(join(tmpdir(), runId));
const containers: string[] = [];
let networkCreated = false;
let completedOutput: string | undefined;
const failures: unknown[] = [];
const secret = randomBytes(32).toString('hex');
const payload = '{\n "message": "zażółć", "value":  2\n}\n';
function docker(args: string[]) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error(`Docker ${args[0]} failed; no credentials are included in diagnostics`);
  }
}
function start(name: string, args: string[]) {
  containers.push(name);
  docker(['run', '-d', '--name', name, ...args]);
}
const delay = () => new Promise((resolve) => setTimeout(resolve, 250));
try {
  const certs = join(temporary, 'certs');
  await mkdir(certs, { mode: 0o755 });
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
      '-keyout',
      join(certs, 'privkey.pem'),
      '-out',
      join(certs, 'fullchain.pem'),
    ],
    { stdio: 'ignore' },
  );
  // Only the test key: retain host ownership and grant read access to the proxy group.
  docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    '0:0',
    '-v',
    `${certs}:/certs`,
    '--entrypoint',
    'sh',
    nginxImage,
    '-c',
    'chgrp 101 /certs/privkey.pem && chmod 640 /certs/privkey.pem',
  ]);
  docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m,mode=1777',
    '-e',
    'TLS_SERVER_NAME=localhost',
    '-v',
    `${certs}:/run/tls:ro`,
    nginxImage,
    '--check',
  ]);
  docker(['network', 'create', runId]);
  networkCreated = true;
  const network = JSON.parse(docker(['network', 'inspect', runId]))[0];
  const base = String(network.IPAM.Config[0].Subnet).split('/')[0].split('.');
  base[3] = '10';
  const proxyIp = base.join('.');
  const redis = `${runId}-redis`,
    gateway = `${runId}-gateway`,
    upstream = `${runId}-upstream`,
    proxy = `${runId}-proxy`;
  start(redis, [
    '--network',
    runId,
    '--network-alias',
    'redis',
    'redis:7-alpine@sha256:57e4255cc971b1c8d6f8a6ca283ac01bc3ecdd914273ef6bfaede87aaecd6541',
    'redis-server',
    '--appendonly',
    'no',
    '--save',
    '',
    '--requirepass',
    secret,
  ]);
  const upstreamCode = `import {createServer} from 'node:http'; createServer((req,res)=>{let chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{res.setHeader('Content-Type','application/json');res.setHeader('Set-Cookie','refresh_token=fixture; HttpOnly; Secure; SameSite=Strict; Path=/');res.end(JSON.stringify({same:Buffer.concat(chunks).toString()===${JSON.stringify(payload)},signature:req.headers['stripe-signature']==='fixture-signature',ip:req.headers['x-forwarded-for'],proto:req.headers['x-forwarded-proto'],forgedHeaders:!!(req.headers.forwarded||req.headers['x-user-role']||req.headers['x-service-token'])}));});}).listen(3100,'0.0.0.0');`;
  start(upstream, [
    '--network',
    runId,
    '--network-alias',
    'upstream',
    '--entrypoint',
    'node',
    'nutriplan-api-gateway:latest',
    '--input-type=module',
    '-e',
    upstreamCode,
  ]);
  const env = [
    'NODE_ENV=production',
    'LOG_LEVEL=silent',
    `JWT_SECRET=${secret}`,
    `SERVICE_TOKEN=${secret}`,
    `REDIS_URL=redis://:${secret}@redis:6379`,
    `TRUSTED_PROXY_IPS=${proxyIp}`,
    'ALLOWED_ORIGINS=https://localhost',
    ...['USERS', 'MENU', 'ORDERS', 'RECOMMENDATIONS', 'PAYMENTS', 'NOTIFICATIONS', 'DELIVERY'].map(
      (service) => `${service}_SERVICE_URL=http://upstream:3100`,
    ),
  ];
  start(gateway, [
    '--network',
    runId,
    '--network-alias',
    'api-gateway',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m,mode=1777',
    ...env.flatMap((value) => ['-e', value]),
    'nutriplan-api-gateway:latest',
  ]);
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      docker([
        'exec',
        gateway,
        'node',
        '-e',
        "fetch('http://127.0.0.1:8080/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))",
      ]);
      break;
    } catch {
      if (attempt === 59) throw new Error('Gateway did not become ready');
      await delay();
    }
  }
  start(proxy, [
    '--network',
    runId,
    '--ip',
    proxyIp,
    '--user',
    '101:101',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--memory=128m',
    '--cpus=1',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m,mode=1777',
    '-p',
    '127.0.0.1::8080',
    '-p',
    '127.0.0.1::8443',
    '-e',
    'TLS_SERVER_NAME=localhost',
    '-v',
    `${certs}:/run/tls:ro`,
    nginxImage,
  ]);
  const bindings = JSON.parse(docker(['inspect', proxy]))[0].NetworkSettings.Ports;
  const httpPort = Number(bindings['8080/tcp'][0].HostPort),
    httpsPort = Number(bindings['8443/tcp'][0].HostPort);
  const ca = await readFile(join(certs, 'fullchain.pem'));
  type Probe = {
    status: number;
    headers: import('node:http').IncomingHttpHeaders;
    body: string;
    protocol?: string;
  };
  function probe({
    tls = true,
    trusted = true,
    method = 'GET',
    path = '/health',
    headers = {},
    body = '',
    version,
  }: {
    tls?: boolean;
    trusted?: boolean;
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
    version?: 'TLSv1.2' | 'TLSv1.3';
  } = {}): Promise<Probe> {
    return new Promise((resolveProbe, reject) => {
      const request = (tls ? httpsRequest : httpRequest)(
        {
          hostname: 'localhost',
          family: 4,
          port: tls ? httpsPort : httpPort,
          method,
          path,
          headers: {
            Host: 'localhost',
            ...headers,
            ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
          },
          ...(tls
            ? {
                rejectUnauthorized: true,
                ca: trusted ? ca : undefined,
                servername: 'localhost',
                minVersion: version ?? 'TLSv1.2',
                maxVersion: version ?? 'TLSv1.3',
              }
            : {}),
        },
        (response) => {
          const negotiatedProtocol = tls
            ? ((response.socket as import('node:tls').TLSSocket | null)?.getProtocol() ?? undefined)
            : undefined;
          let text = '';
          response.on('error', reject);
          response.on('data', (chunk) => (text += chunk));
          response.on('end', () =>
            resolveProbe({
              status: response.statusCode!,
              headers: response.headers,
              body: text,
              protocol: negotiatedProtocol,
            }),
          );
        },
      );
      request.setTimeout(5000, () => request.destroy(new Error('TLS probe timeout')));
      request.on('error', reject);
      request.end(body);
    });
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const ready = await probe({ tls: false, path: '/proxy-health' });
      if (ready.status === 200) break;
    } catch {
      /* Wait only for this isolated proxy. */
    }
    if (attempt === 39) throw new Error('TLS proxy did not become ready');
    await delay();
  }
  const redirect = await probe({
    tls: false,
    path: '/api/v1/auth/login?test=1',
    headers: { Host: 'attacker.invalid' },
  });
  if (
    redirect.status !== 308 ||
    redirect.headers.location !== 'https://localhost/api/v1/auth/login?test=1'
  )
    throw new Error('Unsafe HTTP redirect');
  const protocols = [];
  for (const version of ['TLSv1.2', 'TLSv1.3'] as const) {
    const response = await probe({ version });
    if (response.status !== 200 || response.protocol !== version)
      throw new Error('TLS negotiation failed');
    protocols.push(version);
  }
  let untrustedCertificateRejected = false;
  try {
    await probe({ trusted: false });
  } catch (error) {
    untrustedCertificateRejected = /SELF_SIGNED_CERT/.test(
      String((error as NodeJS.ErrnoException).code),
    );
  }
  if (!untrustedCertificateRejected) throw new Error('Untrusted certificate unexpectedly accepted');
  const forged = await probe({
    method: 'POST',
    path: '/api/v1/payments/webhook',
    body: payload,
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': 'fixture-signature',
      'X-Forwarded-For': '203.0.113.99',
      'X-Forwarded-Proto': 'http',
      Forwarded: 'for=203.0.113.99',
      'X-User-Role': 'ADMIN',
      'X-Service-Token': 'forged',
    },
  });
  const data = JSON.parse(forged.body);
  const edgeClientIp = docker(['logs', proxy])
    .split('\n')
    .find((line) => line.includes(' POST /api/v1/payments/webhook '))
    ?.split(' ')[0];
  if (
    forged.status !== 200 ||
    !data.same ||
    !data.signature ||
    !edgeClientIp ||
    data.ip !== edgeClientIp ||
    data.ip === proxyIp ||
    data.ip === '203.0.113.99' ||
    data.proto !== 'https' ||
    data.forgedHeaders
  )
    throw new Error('Proxy integrity/forwarding failed');
  const counterFor = (ip: string) =>
    docker([
      'exec',
      '-e',
      `REDISCLI_AUTH=${secret}`,
      redis,
      'redis-cli',
      '--raw',
      'GET',
      `rate-limit:gateway:${createHash('sha256').update(ip).digest('hex')}`,
    ]);
  if (
    counterFor(edgeClientIp) !== '1' ||
    counterFor(proxyIp) !== '' ||
    counterFor('203.0.113.99') !== ''
  )
    throw new Error('Anonymous rate limit did not use the actual client IP');
  if (
    !forged.headers['strict-transport-security']?.includes('max-age=31536000') ||
    !forged.headers['set-cookie']?.some(
      (cookie) => cookie.includes('Secure') && cookie.includes('HttpOnly'),
    )
  )
    throw new Error('Security headers/cookies lost');
  const wrongHost = await probe({ headers: { Host: 'attacker.invalid' } });
  if (wrongHost.status !== 421) throw new Error('Unexpected host accepted');
  const oversized = await probe({
    method: 'POST',
    path: '/api/v1/auth/login',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'x'.repeat(110000) }),
  });
  if (oversized.status !== 413) throw new Error('Gateway body limit bypassed');
  const output = resolve(
    process.env.NUTRIPLAN_TLS_OUTPUT ??
      `security/production/tls-${new Date().toISOString().replaceAll(':', '-')}.json`,
  );
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(
    output,
    JSON.stringify(
      {
        date: new Date().toISOString(),
        scope:
          'Isolated Docker Nginx + actual gateway + Redis; controlled upstream, ephemeral localhost certificate. No real production deployment.',
        nginxImage,
        nginxImageId: docker(['inspect', proxy, '--format', '{{.Image}}']),
        gatewayImageId: docker(['inspect', gateway, '--format', '{{.Image}}']),
        httpRedirect: 308,
        nginxConfigChecked: true,
        protocols,
        untrustedCertificateRejected,
        signedBodyPreserved: true,
        signaturePreserved: true,
        spoofedHeadersRejected: true,
        httpsSchemePreserved: true,
        clientIpPreserved: true,
        anonymousRateCounterUsesClientIp: true,
        secureCookiePreserved: true,
        hsts: true,
        wrongHost: 421,
        oversizedBody: 413,
        readonlyProxy: true,
        unprivilegedProxyUid: 101,
        readonlyGateway: true,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  completedOutput = output;
} catch (error) {
  failures.push(error);
} finally {
  for (const name of containers.reverse()) {
    try {
      const id = docker([
        'container',
        'ls',
        '-a',
        '--filter',
        `name=^/${name}$`,
        '--format',
        '{{.ID}}',
      ]);
      if (id) docker(['rm', '-f', id]);
    } catch {
      failures.push(new Error(`Could not remove owned container ${name}`));
    }
  }
  if (networkCreated) {
    try {
      docker(['network', 'rm', runId]);
    } catch {
      failures.push(new Error('Could not remove the owned TLS test network'));
    }
  }
  try {
    await rm(temporary, { recursive: true, force: true });
  } catch (error) {
    failures.push(error);
  }
}
if (failures.length) throw new AggregateError(failures, 'TLS test or cleanup failed');
console.log(JSON.stringify({ passed: true, output: completedOutput }));
