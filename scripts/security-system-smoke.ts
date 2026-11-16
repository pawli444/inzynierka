import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { Agent, request } from 'node:https';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { productionApps, validateProductionCompose } from './security/production-compose.ts';
import { runSystemScenarios, type SystemHarness } from './security/system-scenarios.ts';

if (process.argv.slice(2).some((arg) => arg !== '--build'))
  throw new Error('Usage: node --import tsx scripts/security-system-smoke.ts [--build]');
const id = randomUUID().slice(0, 8),
  project = `nutriplan-system-smoke-${id}`;
const release = `2026.11.16-smoke-${id}`,
  temporary = await mkdtemp(join(tmpdir(), project));
const nodeImage =
  'node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const proxyImage = 'nutriplan-tls-proxy:1.30.6-patched';
const output = resolve(
  process.env.NUTRIPLAN_SYSTEM_OUTPUT ??
    `security/production/system-${new Date().toISOString().replaceAll(':', '-')}.json`,
);
const fixtureEnv: Record<string, string> = {
  POSTGRES_PASSWORD: randomBytes(32).toString('hex'),
  REDIS_PASSWORD: randomBytes(32).toString('hex'),
  JWT_SECRET: randomBytes(32).toString('hex'),
  SERVICE_TOKEN: randomBytes(32).toString('hex'),
  STRIPE_SECRET_KEY: 'sk_test_' + randomBytes(24).toString('hex'),
  STRIPE_WEBHOOK_SECRET: 'whsec_' + randomBytes(24).toString('hex'),
  STRIPE_SUCCESS_URL: 'https://localhost/orders/success',
  STRIPE_CANCEL_URL: 'https://localhost/orders/cancel',
  STRIPE_MOCK: 'false',
  NUTRIPLAN_RELEASE: release,
  PRODUCTION_ALLOWED_ORIGINS: 'https://localhost',
  PRODUCTION_EMAIL_TRANSPORT: 'noop',
  TLS_SERVER_NAME: 'localhost',
  TLS_CERTS_DIR: join(temporary, 'certs'),
  TLS_EDGE_SUBNET: `10.252.${randomBytes(1)[0]}.0/24`,
  ORS_MOCK: 'true',
  FIXTURE_CONTROL_TOKEN: randomBytes(32).toString('hex'),
  GROQ_API_KEY: '',
  ORS_API_KEY: '',
  SENDGRID_API_KEY: '',
};
fixtureEnv.TLS_PROXY_IP = fixtureEnv.TLS_EDGE_SUBNET.split('/')[0].replace(/\.0$/, '.2');
fixtureEnv.TLS_GATEWAY_IP = fixtureEnv.TLS_EDGE_SUBNET.split('/')[0].replace(/\.0$/, '.3');
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
for (const key of [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
])
  if (process.env[key]) env[key] = process.env[key];
const failures: unknown[] = [],
  tagged: string[] = [],
  requests: { method: string; path: string; status: number }[] = [];
let stackCreated = false,
  agent: Agent | undefined;
function run(command: string, args: string[], input?: string, timeout = 240000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...env, ...fixtureEnv },
    input,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    let diagnostic = (result.stderr || result.stdout || String(result.error)).slice(-6000);
    for (const [key, value] of Object.entries(fixtureEnv))
      if (/PASSWORD|SECRET|TOKEN|KEY/.test(key) && value)
        diagnostic = diagnostic.replaceAll(value, '[redacted]');
    throw new Error(`${command} ${args[0] ?? ''} failed: ${diagnostic}`);
  }
  return result.stdout.trim();
}
const files = [
  'docker-compose.yml',
  'docker-compose.prod.yml',
  'docker-compose.tls.yml',
  join(temporary, 'fixture.yml'),
];
const compose = (args: string[], input?: string, timeout?: number) =>
  run(
    'docker',
    [
      'compose',
      '--env-file',
      join(temporary, 'fixture.env'),
      '-p',
      project,
      ...files.flatMap((file) => ['-f', file]),
      ...args,
    ],
    input,
    timeout,
  );
const sql = (database: string, query: string) => {
  if (
    ![
      'users',
      'menu',
      'recommendations',
      'orders',
      'payments',
      'notifications',
      'delivery',
    ].includes(database)
  )
    throw new Error('Unknown fixture database');
  return compose(
    [
      'exec',
      '-T',
      'postgres',
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'nutriplan',
      '-d',
      database,
    ],
    query,
  );
};
function log(phase: string) {
  console.log(JSON.stringify({ project, phase }));
}
async function certs(directory: string, hostname: string, gid: number) {
  await mkdir(directory, { mode: 0o755 });
  run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    `/CN=${hostname}`,
    '-addext',
    `subjectAltName=DNS:${hostname}`,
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
    `chgrp ${gid} /certs/privkey.pem && chmod 640 /certs/privkey.pem`,
  ]);
}
const prismaDatabases = ['users', 'menu', 'recommendations', 'orders', 'payments'];
function migrationCounts() {
  return Object.fromEntries([
    ...prismaDatabases.map((name) => [
      name,
      Number(sql(name, 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL')),
    ]),
    ['notifications', Number(sql('notifications', 'SELECT count(*) FROM "NotificationMigration"'))],
    ['delivery', Number(sql('delivery', 'SELECT count(*) FROM "DeliveryMigration"'))],
  ]);
}
let report: Record<string, unknown> | undefined;
try {
  if (!/^nutriplan-system-smoke-[a-f0-9]{8}$/.test(project))
    throw new Error('Unsafe fixture project name');
  if (process.argv.includes('--build'))
    run('docker', ['build', '--pull', '-t', proxyImage, 'docker/nginx'], undefined, 600000);
  await certs(fixtureEnv.TLS_CERTS_DIR, 'localhost', 101);
  const providerCerts = join(temporary, 'provider-certs');
  await certs(providerCerts, 'api.stripe.com', 1000);
  await writeFile(
    join(temporary, 'fixture.env'),
    Object.entries(fixtureEnv)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  const q = (value: unknown) => JSON.stringify(value);
  await writeFile(
    files[3],
    `services:
  tls-proxy:
    ports: !override ['127.0.0.1::8080', '127.0.0.1::8443']
  payments-service:
    environment:
      NODE_EXTRA_CA_CERTS: /run/provider-ca.pem
    volumes:
      - type: bind
        source: ${q(join(providerCerts, 'fullchain.pem'))}
        target: /run/provider-ca.pem
        read_only: true
    depends_on:
      fixture-stripe: { condition: service_healthy }
  fixture-stripe:
    image: ${q(nodeImage)}
    user: '1000:1000'
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    sysctls: { net.ipv4.ip_unprivileged_port_start: '0' }
    tmpfs: ['/tmp:rw,noexec,nosuid,size=32m,mode=1777']
    mem_limit: 128m
    cpus: 1.0
    environment:
      FIXTURE_STRIPE_KEY: ${q(fixtureEnv.STRIPE_SECRET_KEY)}
      FIXTURE_CONTROL_TOKEN: ${q(fixtureEnv.FIXTURE_CONTROL_TOKEN)}
      NODE_EXTRA_CA_CERTS: /run/provider-certs/fullchain.pem
    volumes:
      - ${q(resolve('scripts/security/system-stripe-provider.ts') + ':/fixture/provider.ts:ro')}
      - ${q(providerCerts + ':/run/provider-certs:ro')}
    command: ['node', '/fixture/provider.ts']
    networks:
      default:
        aliases: [api.stripe.com]
    healthcheck:
      test: ['CMD', 'node', '-e', "fetch('https://api.stripe.com/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
      interval: 2s
      timeout: 3s
      retries: 20
networks:
  default:
    internal: true
`,
  );
  const rendered = JSON.parse(compose(['config', '--format', 'json']));
  const issues = validateProductionCompose(rendered, { tls: true });
  if (issues.length) throw new Error(issues.join('\n'));
  if (process.argv.includes('--build')) {
    log('building isolated release images');
    compose(['pull', 'redis', 'fixture-stripe'], undefined, 300000);
    compose(
      ['build', '--pull', ...productionApps, 'migrations', 'postgres', 'tls-proxy'],
      undefined,
      1200000,
    );
    tagged.push(
      ...[...productionApps, 'migrations', 'postgres', 'tls-proxy'].map(
        (name) => rendered.services[name].image,
      ),
    );
  } else {
    const map = [
      ...productionApps.map((name) => [`nutriplan-${name}:latest`, rendered.services[name].image]),
      ['nutriplan-migrations:local', rendered.services.migrations.image],
      ['nutriplan-postgres:16-patched', rendered.services.postgres.image],
      [proxyImage, rendered.services['tls-proxy'].image],
    ];
    for (const [source, target] of map) {
      run('docker', ['image', 'tag', source, target]);
      tagged.push(target);
    }
  }
  log('starting real production entrypoints and migrations');
  stackCreated = true;
  compose(
    ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180'],
    undefined,
    240000,
  );
  const runtime = [];
  const baseLayers: string[] = JSON.parse(
    run('docker', ['image', 'inspect', nodeImage, '--format', '{{json .RootFS.Layers}}']),
  );
  for (const name of productionApps) {
    const container = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', name])]))[0];
    const who = compose(['exec', '-T', name, 'whoami']);
    const layers: string[] = JSON.parse(
      run('docker', ['image', 'inspect', container.Image, '--format', '{{json .RootFS.Layers}}']),
    );
    const nodeVersion = compose(['exec', '-T', name, 'node', '--version']);
    if (nodeVersion !== 'v24.22.3' || !baseLayers.every((layer, index) => layers[index] === layer))
      throw new Error(`Application image was not built from the pinned Node base: ${name}`);
    if (
      who !== 'node' ||
      !container.HostConfig.ReadonlyRootfs ||
      !container.HostConfig.CapDrop.includes('ALL')
    )
      throw new Error(`Runtime restrictions missing: ${name}`);
    compose([
      'exec',
      '-T',
      name,
      'node',
      '--input-type=module',
      '-e',
      `import{writeFileSync}from'node:fs';let denied=false;try{writeFileSync('/app/services/${name}/.readonly-check','test')}catch(e){if(e.code!=='EROFS')throw e;denied=true}if(!denied)process.exit(1)`,
    ]);
    runtime.push({
      service: name,
      user: who,
      nodeVersion,
      pinnedBaseVerified: true,
      readonlyVerified: true,
      capDrop: container.HostConfig.CapDrop,
      securityOpt: container.HostConfig.SecurityOpt,
      memory: container.HostConfig.Memory,
      nanoCpus: container.HostConfig.NanoCpus,
      imageId: container.Image,
      health: container.State.Health?.Status ?? 'running',
    });
  }
  for (const name of ['postgres', 'redis']) {
    const container = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', name])]))[0];
    if (Object.values(container.NetworkSettings.Ports ?? {}).some((bindings) => bindings !== null))
      throw new Error('Database port published');
  }
  const before = migrationCounts();
  compose(['run', '--rm', '--no-deps', 'migrations']);
  const after = migrationCounts();
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error('Migrations are not idempotent');
  log('all eight applications running as node with readonly; migration replay passed');
  const proxy = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', 'tls-proxy'])]))[0];
  const port = Number(proxy.NetworkSettings.Ports['8443/tcp'][0].HostPort);
  agent = new Agent({
    ca: await readFile(join(fixtureEnv.TLS_CERTS_DIR, 'fullchain.pem')),
    keepAlive: true,
    rejectUnauthorized: true,
  });
  const api: SystemHarness['api'] = (path, options = {}) =>
    new Promise((resolveApi, reject) => {
      const method = options.method ?? 'GET',
        body =
          options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
      const req = request(
        {
          hostname: 'localhost',
          family: 4,
          port,
          path,
          method,
          agent,
          servername: 'localhost',
          headers: {
            Host: 'localhost',
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
            ...(body === undefined
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': String(Buffer.byteLength(body)),
                }),
            ...options.headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => (raw += chunk));
          res.on('error', reject);
          res.on('end', () => {
            requests.push({ method, path, status: res.statusCode! });
            let data;
            try {
              data = raw ? JSON.parse(raw) : null;
            } catch {
              reject(new Error(`${method} ${path}: non-JSON response (${res.statusCode})`));
              return;
            }
            if (res.statusCode !== (options.status ?? 200)) {
              reject(
                new Error(
                  `${method} ${path}: expected ${options.status ?? 200}, received ${res.statusCode} (${data?.error?.code ?? 'unknown'})`,
                ),
              );
              return;
            }
            resolveApi({ data, headers: res.headers, status: res.statusCode! });
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(25000, () => req.destroy(new Error('System API timeout')));
      req.end(body);
    });
  const completeSession = (sessionId: string) =>
    JSON.parse(
      compose(
        [
          'exec',
          '-T',
          'fixture-stripe',
          'node',
          '--input-type=module',
          '-e',
          `const id=JSON.parse(await new Promise(r=>{let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>r(s))}));const r=await fetch('https://api.stripe.com/fixture/complete',{method:'POST',headers:{'Content-Type':'application/json','X-Fixture-Token':process.env.FIXTURE_CONTROL_TOKEN},body:JSON.stringify({sessionId:id})});if(!r.ok)throw Error('Fixture failed');console.log(await r.text())`,
        ],
        JSON.stringify(sessionId),
      ),
    );
  const scenarios = await runSystemScenarios({
    api,
    sql,
    completeSession,
    webhookSecret: fixtureEnv.STRIPE_WEBHOOK_SECRET,
  });
  log('HTTPS business scenarios and real event workers passed');
  report = {
    date: new Date().toISOString(),
    project,
    scope:
      'All eight real application entrypoints and workers in production Compose + TLS. Fresh private PostgreSQL/Redis. Controlled HTTPS Stripe endpoint for real SDK, ORS existing mock, email noop; no real providers or user data.',
    runtime,
    migrationCounts: after,
    migrationsIdempotent: true,
    databasesPublishedPorts: 0,
    httpsCertificateValidated: true,
    scenarios,
    requests,
  };
} catch (error) {
  failures.push(error);
} finally {
  agent?.destroy();
  if (stackCreated)
    try {
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
    } catch (error) {
      failures.push(error);
    }
  for (const image of tagged)
    try {
      run('docker', ['image', 'rm', image]);
    } catch (error) {
      failures.push(error);
    }
  try {
    await rm(temporary, { recursive: true, force: true });
  } catch (error) {
    failures.push(error);
  }
}
if (failures.length)
  throw new AggregateError(
    failures,
    'Production system smoke failed; owned stack cleanup attempted',
  );
if (!report) throw new Error('Missing system smoke result');
await mkdir(resolve(output, '..'), { recursive: true });
await writeFile(
  output,
  JSON.stringify({ ...report, cleanupComplete: true, passed: true }, null, 2) + '\n',
  { flag: 'wx' },
);
console.log(JSON.stringify({ passed: true, output }));
