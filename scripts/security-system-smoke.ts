import { runResilienceScenarios } from './resilience/scenarios.ts';
import { createResilienceControl } from './resilience/control.ts';
import { resilienceOverride } from './resilience/compose.ts';
import { verifyApplicationSources } from './e2e/images.ts';
import { startObservabilityFixture } from './observability-fixture.ts';
import { spawnSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { Agent, request } from 'node:https';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { productionApps, validateProductionCompose } from './security/production-compose.ts';
import { runSystemScenarios, type SystemHarness } from './security/system-scenarios.ts';
import { runBrowserScenarios } from './e2e/scenarios.ts';
import { sessionImages } from './e2e/images.ts';
import { loadOverride } from './load/compose.ts';
import { verifyProductionFrontend } from './production/frontend-check.ts';
import { verifyBusinessBackup } from './production/backup-system-check.ts';
import { unpackedImageBytes } from './production/image-size.ts';
import { runLoadScenarios, type LoadScenario } from './load/scenarios.ts';

if (
  process.argv
    .slice(2)
    .some((arg) => !['--build', '--e2e', '--load', '--chaos', '--production'].includes(arg))
)
  throw new Error(
    'Usage: node --import tsx scripts/security-system-smoke.ts [--build] [--e2e|--load|--chaos|--production]',
  );
const e2e = process.argv.includes('--e2e');
const rehearsal = e2e && process.env.NUTRIPLAN_E2E_REHEARSAL === 'true';
const load = process.argv.includes('--load');
const chaos = process.argv.includes('--chaos');
const production = process.argv.includes('--production');
const startedAt = new Date().toISOString(),
  startedClock = performance.now();
if ([e2e, load, chaos, production].filter(Boolean).length > 1)
  throw new Error('Select a single system-test mode');
const imageRelease = e2e ? process.env.NUTRIPLAN_E2E_IMAGE_RELEASE : undefined;
if (imageRelease && !/^\d{4}\.\d{2}\.\d{2}-e2e-[a-f0-9]{8}$/.test(imageRelease))
  throw new Error('Unsafe E2E image release');
const id = randomUUID().slice(0, 8),
  project = `${chaos ? 'nutriplan-chaos' : load ? 'nutriplan-load' : 'nutriplan-system-smoke'}-${id}`;
const release = `2026.11.16-smoke-${id}`,
  temporary = await mkdtemp(join(tmpdir(), project));
const nodeImage =
  'node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const proxyImage = production
  ? 'nutriplan-tls-proxy:1.30.6-i130-check'
  : 'nutriplan-tls-proxy:1.30.6-patched';
const output = resolve(
  process.env.NUTRIPLAN_SYSTEM_OUTPUT ??
    (production
      ? `testing/reports/i130-system-${id}.json`
      : chaos
        ? `testing/reports/resilience-I127-${id}.json`
        : `security/production/system-${new Date().toISOString().replaceAll(':', '-')}.json`),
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
  GROQ_API_KEY: chaos || rehearsal ? 'gsk_' + randomBytes(24).toString('hex') : '',
  ORS_API_KEY: '',
  SENDGRID_API_KEY: '',
};
if (e2e) {
  fixtureEnv.PRODUCTION_ALLOWED_ORIGINS = 'https://localhost:8443';
  fixtureEnv.STRIPE_SUCCESS_URL = 'https://localhost:8443/orders/success';
  fixtureEnv.STRIPE_CANCEL_URL = 'https://localhost:8443/orders/cancel';
}
fixtureEnv.TLS_PROXY_IP = fixtureEnv.TLS_EDGE_SUBNET.split('/')[0].replace(/\.0$/, '.2');
fixtureEnv.TLS_GATEWAY_IP = fixtureEnv.TLS_EDGE_SUBNET.split('/')[0].replace(/\.0$/, '.3');
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
for (const key of [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
  'DOCKER_BUILDKIT',
  'COMPOSE_PARALLEL_LIMIT',
])
  if (process.env[key]) env[key] = process.env[key];
const resilienceEvidence: Record<string, unknown>[] = [];
let sourceEvidence: Awaited<ReturnType<typeof verifyApplicationSources>> | undefined;
let frontendEvidence: Awaited<ReturnType<typeof verifyProductionFrontend>> | undefined;
let failureDiagnostics: string | undefined;
const failures: unknown[] = [],
  tagged: string[] = [],
  requests: {
    method: string;
    path: string;
    status: number;
    correlationId?: string;
    failureOrigin?: string;
  }[] = [];
let monitoring: Awaited<ReturnType<typeof startObservabilityFixture>> | undefined;
let stackCreated = false,
  cleaningUp = false,
  interrupted = false,
  agent: Agent | undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    interrupted = true;
  });
function run(command: string, args: string[], input?: string, timeout = 240000) {
  if (interrupted && !cleaningUp) throw new Error('System test interrupted');
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...env, ...fixtureEnv },
    input,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    let diagnostic = [
      result.error ? String(result.error) : '',
      result.stderr?.slice(-3000),
      result.stdout?.slice(-3000),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(-6000);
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
  ...(load
    ? [join(temporary, 'load.yml')]
    : chaos || rehearsal
      ? [join(temporary, 'groq.yml')]
      : []),
  ...(rehearsal ? [join(temporary, 'inbox.yml')] : []),
];
const composeArguments = (args: string[]) => [
  'compose',
  '--env-file',
  join(temporary, 'fixture.env'),
  '-p',
  project,
  ...files.flatMap((file) => ['-f', file]),
  ...args,
];
const compose = (args: string[], input?: string, timeout?: number) =>
  run('docker', composeArguments(args), input, timeout);
const executeCompose = (args: string[]) =>
  new Promise<number | null>((done, reject) => {
    const child = spawn('docker', composeArguments(args), {
      env: { ...env, ...fixtureEnv },
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', done);
  });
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
  if (!/^(nutriplan-system-smoke|nutriplan-load|nutriplan-chaos)-[a-f0-9]{8}$/.test(project))
    throw new Error('Unsafe fixture project name');
  if (chaos && !process.argv.includes('--build')) sourceEvidence = await verifyApplicationSources();
  if (process.argv.includes('--build'))
    run(
      'docker',
      [
        'build',
        '--pull',
        '-t',
        proxyImage,
        ...(production ? ['-f', 'docker/nginx/production.Dockerfile', '.'] : ['docker/nginx']),
      ],
      undefined,
      600000,
    );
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
  if (chaos || rehearsal) {
    const groqCertificates = join(temporary, 'groq-certs');
    await certs(groqCertificates, 'api.groq.com', 1000);
    await writeFile(
      files[4],
      resilienceOverride({
        certificates: groqCertificates,
        nodeImage,
        key: fixtureEnv.GROQ_API_KEY,
      }),
      { mode: 0o600 },
    );
  }
  if (rehearsal)
    await writeFile(
      join(temporary, 'inbox.yml'),
      `services:
  notifications-service:
    environment:
      EMAIL_TRANSPORT: mailhog
      SMTP_HOST: fixture-inbox
    depends_on:
      fixture-inbox: { condition: service_healthy }
  fixture-inbox:
    image: axllent/mailpit:v1.33.1@sha256:aef2aacc11f075ec0fb6874275ee4a421e688e11a96ebb296134d1735c7761ce
    user: '1000:1000'
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    tmpfs: ['/tmp:rw,noexec,nosuid,size=64m,mode=1777']
    mem_limit: 128m
    cpus: 0.5
    environment:
      MP_DATABASE: /tmp/mailpit.db
    networks:
      default: {}
      tls-edge:
        ipv4_address: ${fixtureEnv.TLS_EDGE_SUBNET.split('/')[0].replace(/\.0$/, '.4')}
    healthcheck:
      test: ['CMD', '/mailpit', 'readyz']
      interval: 2s
      retries: 20
`,
      { mode: 0o600 },
    );
  if (e2e) {
    if (!process.env.NUTRIPLAN_E2E_BROWSER_IMAGE || !process.env.NUTRIPLAN_E2E_OUTPUT)
      throw new Error('Use npm run test:e2e');
    const template = await readFile('docker/nginx/nginx.conf.template', 'utf8');
    await writeFile(
      join(temporary, 'nginx-e2e.conf.template'),
      template.replace(
        'set $api_backend http://api-gateway:8080;',
        'set $api_backend http://127.0.0.1:8081;\n            if ($uri ~ "^/(api/|health$)") { set $api_backend http://api-gateway:8080; }',
      ),
    );
  }
  await writeFile(
    files[3],
    `services:
${e2e ? [...productionApps.filter((name) => name !== 'payments-service'), 'postgres', 'redis'].map((name) => `  ${name}:\n    healthcheck:\n      interval: 2s\n      start_period: 10s\n      start_interval: 1s\n`).join('') : ''}  tls-proxy:
    ports: !override ['127.0.0.1::8080', '127.0.0.1::8443'${e2e ? ", '127.0.0.1::3000'" : ''}]
${
  e2e
    ? `    volumes:
      - ${q(join(temporary, 'nginx-e2e.conf.template') + ':/opt/nutriplan/nginx.conf.template:ro')}
    healthcheck:
      interval: 2s
      start_period: 10s
      start_interval: 1s
  fixture-browser:
    image: ${q(process.env.NUTRIPLAN_E2E_BROWSER_IMAGE)}
    user: '1000:1000'
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    tmpfs: ['/tmp:rw,exec,nosuid,size=1g,mode=1777']
    shm_size: 256m
    mem_limit: 1g
    cpus: 2.0
    environment:
      HOME: /tmp
    network_mode: service:tls-proxy
    depends_on:
      tls-proxy: { condition: service_healthy }
    volumes:
      - ${q(resolve('node_modules') + ':/workspace/node_modules:ro')}
      - ${q(resolve('frontend/dist') + ':/site:ro')}
      - ${q(resolve('scripts/e2e/browser-server.ts') + ':/fixture/browser-server.ts:ro')}
    command: ['node', '/fixture/browser-server.ts']
    healthcheck:
      test: ['CMD', 'node', '-e', "Promise.all([fetch('http://127.0.0.1:8081'),fetch('http://127.0.0.1:3000')]).then(()=>{}).catch(()=>process.exit(1))"]
      interval: 2s
      timeout: 3s
      retries: 20
`
    : ''
}  payments-service:
${e2e ? '    healthcheck:\n      interval: 2s\n      start_period: 10s\n      start_interval: 1s\n' : ''}    environment:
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
  const loadStripeMock =
    load &&
    process.env.NUTRIPLAN_LOAD_SCENARIO === 'smoke' &&
    process.env.NUTRIPLAN_LOAD_VERIFY !== 'true';
  if (load) {
    if (!process.env.NUTRIPLAN_LOAD_OUTPUT || !process.env.NUTRIPLAN_LOAD_IMAGE)
      throw new Error('Use npm run test:load');
    await writeFile(
      files[4],
      loadOverride({
        temporary,
        output: resolve(process.env.NUTRIPLAN_LOAD_OUTPUT),
        project,
        image: process.env.NUTRIPLAN_LOAD_IMAGE,
        trace: process.env.NUTRIPLAN_LOAD_TRACE === 'true',
        stripeMock: loadStripeMock,
      }),
    );
  }
  const rendered = JSON.parse(
    compose([...(load ? ['--profile', 'load-generator'] : []), 'config', '--format', 'json']),
  );
  const validationConfig = structuredClone(rendered);
  if (rehearsal) {
    const { environment } = rendered.services['notifications-service'];
    if (
      environment.EMAIL_TRANSPORT !== 'mailhog' ||
      environment.SMTP_HOST !== 'fixture-inbox' ||
      rendered.services['fixture-inbox'].ports?.length ||
      rendered.services['fixture-groq'].ports?.length ||
      !rendered.networks.default.internal
    )
      throw new Error('Defense providers must be isolated');
    // Validate the production settings with the rehearsal-only SMTP override removed.
    validationConfig.services['notifications-service'].environment.EMAIL_TRANSPORT = 'noop';
  }
  if (load) {
    for (const name of ['api-gateway', 'recommendations-service']) {
      const actual = rendered.services[name].environment;
      if (
        actual.NODE_ENV !== 'test' ||
        actual.RATE_LIMIT_PROFILE !== 'load' ||
        actual.NUTRIPLAN_LOAD_TEST_ID !== project
      )
        throw new Error('Load limit profile is not isolated');
      // Validate all original hardening settings, except the explicit test environment override.
      validationConfig.services[name].environment.NODE_ENV = 'production';
    }
    if (!rendered.networks.default.internal || !rendered.networks['tls-edge'].internal)
      throw new Error('Load tests require networks without external egress');
    for (const name of productionApps) {
      const allowedFixtures = {
        '/fixture/network-audit.ts': resolve('scripts/load/network-audit.ts'),
        ...(name === 'menu-service' ? { '/app/data': resolve('data') } : {}),
      } as Record<string, string>;
      const service = validationConfig.services[name];
      // Production forbids host source mounts. Exempt only the read-only files of this test.
      service.volumes = service.volumes.filter(
        (mount: { type: string; read_only: boolean; source: string; target: string }) =>
          !(
            mount.type === 'bind' &&
            mount.read_only &&
            Object.hasOwn(allowedFixtures, mount.target) &&
            allowedFixtures[mount.target] === mount.source
          ),
      );
    }
    if (loadStripeMock) {
      const actual = rendered.services['payments-service'].environment;
      if (actual.NODE_ENV !== 'test' || actual.STRIPE_MOCK !== 'true')
        throw new Error('Load smoke requires the isolated Stripe mock');
      Object.assign(validationConfig.services['payments-service'].environment, {
        NODE_ENV: 'production',
        STRIPE_MOCK: 'false',
      });
    }
  }
  if (e2e) {
    const browserPorts = rendered.services['tls-proxy'].ports.filter(
      (port: { target: number }) => port.target === 3000,
    );
    if (browserPorts.length !== 1 || browserPorts[0].host_ip !== '127.0.0.1')
      throw new Error('Browser control must bind only to loopback');
    validationConfig.services['tls-proxy'].ports = validationConfig.services[
      'tls-proxy'
    ].ports.filter((port: { target: number }) => port.target !== 3000);
  }
  const issues = validateProductionCompose(validationConfig, { tls: true });
  if (issues.length) throw new Error(issues.join('\n'));
  if (process.argv.includes('--build')) {
    log('building isolated release images');
    compose(['pull', 'redis', 'fixture-stripe'], undefined, 300000);
    tagged.push(
      ...[...productionApps, 'migrations', 'postgres', 'tls-proxy'].map(
        (name) => rendered.services[name].image,
      ),
    );
    compose(
      ['build', '--pull', ...productionApps, 'migrations', 'postgres', 'tls-proxy'],
      undefined,
      1200000,
    );
    if (imageRelease)
      for (const [index, name] of [
        ...productionApps,
        'migrations',
        'postgres',
        'tls-proxy',
      ].entries())
        run('docker', [
          'image',
          'tag',
          rendered.services[name].image,
          sessionImages(imageRelease)[index],
        ]);
  } else {
    const map = imageRelease
      ? [...productionApps, 'migrations', 'postgres', 'tls-proxy'].map((name, index) => [
          sessionImages(imageRelease)[index],
          rendered.services[name].image,
        ])
      : [
          ...productionApps.map((name) => [
            `nutriplan-${name}:${production ? 'i130-check' : 'latest'}`,
            rendered.services[name].image,
          ]),
          [
            `nutriplan-migrations:${production ? 'i130-check' : 'local'}`,
            rendered.services.migrations.image,
          ],
          [
            `nutriplan-postgres:16-${production ? 'i130-check' : 'patched'}`,
            rendered.services.postgres.image,
          ],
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
  const driverStatus: string[][] = JSON.parse(
    run('docker', ['info', '--format', '{{json .DriverStatus}}']),
  );
  const containerdStore = driverStatus.some((row) => row.includes('io.containerd.snapshotter.v1'));
  let strippedNodeHash: string | undefined;
  let alpineLayers: string[] | undefined;
  const contextEndpoint = JSON.parse(run('docker', ['context', 'inspect']))[0].Endpoints.docker
    .Host;
  const dockerEndpoint = process.env.DOCKER_CONTEXT
    ? contextEndpoint
    : (process.env.DOCKER_HOST ?? contextEndpoint);
  if (production && !dockerEndpoint.startsWith('unix://'))
    throw new Error('Production image-size evidence requires a local Linux Docker Unix socket');
  for (const name of productionApps) {
    const container = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', name])]))[0];
    const who = compose(['exec', '-T', name, 'whoami']);
    const layers: string[] = JSON.parse(
      run('docker', ['image', 'inspect', container.Image, '--format', '{{json .RootFS.Layers}}']),
    );
    const nodeVersion = compose(['exec', '-T', name, 'node', '--version']);
    const compressedImageBytes = Number(
      run('docker', ['image', 'inspect', container.Image, '--format', '{{.Size}}']),
    );
    const imageBytes = production
      ? await unpackedImageBytes(dockerEndpoint.slice(7), container.Image)
      : compressedImageBytes;
    if (production) {
      if (imageBytes >= 200_000_000) throw new Error(`Application image exceeds 200 MB: ${name}`);
      if (container.HostConfig.RestartPolicy.Name !== 'unless-stopped')
        throw new Error(`Production restart policy missing: ${name}`);
      compose([
        'exec',
        '-T',
        name,
        'node',
        '-e',
        "const fs=require('node:fs');for(const p of ['node_modules/prisma','node_modules/jest','node_modules/typescript','node_modules/@playwright/test','libs/testing','/usr/local/lib/node_modules/npm'])if(fs.existsSync(p))throw Error('Development tool in runtime: '+p)",
      ]);
    }
    const fullNodeBase = baseLayers.every((layer, index) => layers[index] === layer);
    let nodeExecutableSha256: string | undefined;
    if (!fullNodeBase) {
      if (!strippedNodeHash) {
        const helperImage = `nutriplan-node-runtime:${release}`;
        tagged.push(helperImage);
        run(
          'docker',
          [
            'build',
            '--pull=false',
            '--target',
            'node-runtime',
            '-t',
            helperImage,
            '-f',
            'services/api-gateway/Dockerfile',
            '.',
          ],
          undefined,
          180000,
        );
        strippedNodeHash = run('docker', [
          'run',
          '--rm',
          '--network',
          'none',
          '--entrypoint',
          'sha256sum',
          helperImage,
          '/usr/local/bin/node',
        ]).split(' ')[0];
      }
      const actualHash = compose(['exec', '-T', name, 'sha256sum', '/usr/local/bin/node']).split(
        ' ',
      )[0];
      nodeExecutableSha256 = actualHash;
      if (!alpineLayers) {
        const alpineImage =
          'alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf';
        if (
          spawnSync('docker', ['image', 'inspect', alpineImage], { env, stdio: 'ignore' })
            .status !== 0
        ) {
          run('docker', ['pull', alpineImage], undefined, 120000);
          tagged.push(alpineImage);
        }
        alpineLayers = JSON.parse(
          run('docker', ['image', 'inspect', alpineImage, '--format', '{{json .RootFS.Layers}}']),
        ) as string[];
      }
      if (
        actualHash !== strippedNodeHash ||
        !alpineLayers.every((layer, index) => layers[index] === layer)
      )
        throw new Error(`Pinned Alpine / stripped Node provenance failed: ${name}`);
    }
    if (nodeVersion !== 'v24.22.3') throw new Error(`Pinned Node version missing: ${name}`);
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
      nodeEnv: container.Config.Env.find((entry: string) => entry.startsWith('NODE_ENV='))?.slice(
        9,
      ),
      rateLimitProfile: container.Config.Env.find((entry: string) =>
        entry.startsWith('RATE_LIMIT_PROFILE='),
      )?.slice(19),
      user: who,
      nodeVersion,
      pinnedBaseVerified: true,
      ...(production
        ? {
            nodeExecutableSha256,
            nodeProvenance: fullNodeBase
              ? 'pinned complete Node base'
              : 'pinned Alpine + stripped executable verified against pinned Node build stage',
          }
        : {}),
      readonlyVerified: true,
      capDrop: container.HostConfig.CapDrop,
      securityOpt: container.HostConfig.SecurityOpt,
      memory: container.HostConfig.Memory,
      nanoCpus: container.HostConfig.NanoCpus,
      imageId: container.Image,
      imageBytes,
      ...(production
        ? {
            imageSizeMetric: 'sum of unpacked layer bytes from Docker history API',
            inspectImageBytes: compressedImageBytes,
            ...(containerdStore ? { compressedImageBytes } : {}),
            localStoreSize: run('docker', [
              'image',
              'ls',
              '--format',
              '{{.Size}}',
              rendered.services[name].image,
            ]),
          }
        : {}),
      health: container.State.Health?.Status ?? 'running',
    });
  }
  for (const name of ['postgres', 'redis']) {
    const container = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', name])]))[0];
    if (Object.values(container.NetworkSettings.Ports ?? {}).some((bindings) => bindings !== null))
      throw new Error('Database port published');
  }
  const before = migrationCounts();
  if (!e2e && !load) compose(['run', '--rm', '--no-deps', 'migrations']);
  const after = e2e || load ? before : migrationCounts();
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error('Migrations are not idempotent');
  log(
    e2e || load
      ? 'all eight applications running as node with readonly; fresh migrations applied'
      : 'all eight applications running as node with readonly; migration replay passed',
  );
  const proxy = JSON.parse(run('docker', ['inspect', compose(['ps', '-q', 'tls-proxy'])]))[0];
  const port = load ? 0 : Number(proxy.NetworkSettings.Ports['8443/tcp'][0].HostPort);
  agent = new Agent({
    ca: await readFile(join(fixtureEnv.TLS_CERTS_DIR, 'fullchain.pem')),
    keepAlive: true,
    rejectUnauthorized: true,
  });
  if (production) {
    frontendEvidence = await verifyProductionFrontend({
      agent,
      httpsPort: port,
      httpPort: Number(proxy.NetworkSettings.Ports['8080/tcp'][0].HostPort),
    });
    log('production SPA, static assets, API separation and HTTP to HTTPS verified');
  }
  const setupApi: SystemHarness['api'] = async (path, options = {}) => {
    // Fully internal Docker networks deliberately have no host-published listener.
    // Only fixture setup uses this local HTTP client; k6 measures HTTPS through Nginx.
    const result = JSON.parse(
      compose(
        [
          'exec',
          '-T',
          'api-gateway',
          'node',
          '--input-type=module',
          '-e',
          `import{readFileSync}from'node:fs';const{path,options:o}=JSON.parse(readFileSync(0,'utf8'));const r=await fetch('http://127.0.0.1:8080'+path,{method:o.method??'GET',headers:{'Content-Type':'application/json',...(o.token?{Authorization:'Bearer '+o.token}:{}),...o.headers},body:o.raw??(o.body===undefined?undefined:JSON.stringify(o.body)),signal:AbortSignal.timeout(25000)});console.log(JSON.stringify({status:r.status,headers:{...Object.fromEntries(r.headers),'set-cookie':r.headers.getSetCookie()},data:await r.json()}))`,
        ],
        JSON.stringify({ path, options }),
      ),
    );
    requests.push({ method: options.method ?? 'GET', path, status: result.status });
    if (result.status !== (options.status ?? 200))
      throw new Error(
        `Fixture ${options.method ?? 'GET'} ${path}: expected ${options.status ?? 200}, got ${result.status} (${result.data?.error?.code ?? 'unknown'})`,
      );
    return result;
  };
  const api: SystemHarness['api'] = load
    ? setupApi
    : (path, options = {}) =>
        new Promise((resolveApi, reject) => {
          const method = options.method ?? 'GET',
            body =
              options.raw ??
              (options.body === undefined ? undefined : JSON.stringify(options.body));
          const req = request(
            {
              signal: AbortSignal.timeout(options.timeoutMs ?? 25000),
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
                const row: (typeof requests)[number] = { method, path, status: res.statusCode! };
                requests.push(row);
                let data;
                try {
                  data = raw ? JSON.parse(raw) : null;
                } catch {
                  reject(new Error(`${method} ${path}: non-JSON response (${res.statusCode})`));
                  return;
                }
                if (res.statusCode !== (options.status ?? 200)) {
                  if (production) {
                    const correlationId =
                      res.headers['x-correlation-id'] ?? data?.error?.correlationId;
                    if (typeof correlationId === 'string' && /^[a-f0-9-]{36}$/i.test(correlationId))
                      row.correlationId = correlationId;
                    row.failureOrigin =
                      data?.error?.message === 'Requested service is temporarily unavailable'
                        ? 'gateway-proxy'
                        : data?.error?.message === 'Internal server error'
                          ? 'application-error-handler'
                          : 'other';
                  }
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
          req.on('error', (error) => reject(new Error(`${method} ${path}: ${error.message}`)));
          req.setTimeout(options.timeoutMs ?? 25000, () =>
            req.destroy(new Error(`System API timeout: ${method} ${path}`)),
          );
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
  const harness: SystemHarness = {
    api,
    sql,
    completeSession,
    webhookSecret: fixtureEnv.STRIPE_WEBHOOK_SECRET,
  };
  if (load)
    await writeFile(
      resolve(process.env.NUTRIPLAN_LOAD_OUTPUT!, 'runtime.json'),
      JSON.stringify(
        {
          runtime,
          resources: Object.fromEntries(
            [...productionApps, 'postgres', 'redis', 'tls-proxy', 'fixture-k6'].map((name) => [
              name,
              {
                image: rendered.services[name].image,
                cpu: Number(rendered.services[name].cpus),
                memoryBytes: Number(rendered.services[name].mem_limit),
              },
            ]),
          ),
        },
        null,
        2,
      ) + '\n',
    );
  if (load && process.env.NUTRIPLAN_LOAD_OBSERVABILITY === 'true')
    monitoring = await startObservabilityFixture({
      project,
      temporary,
      token: fixtureEnv.SERVICE_TOKEN,
      compose,
    });
  const scenarios = chaos
    ? await runResilienceScenarios(
        harness,
        createResilienceControl({
          project,
          compose,
          inspect: (ids) => JSON.parse(run('docker', ['inspect', ...ids])),
          record: (row) => {
            resilienceEvidence.push(row);
            log('chaos: ' + String(row.scenario));
          },
        }),
      ).then(() => resilienceEvidence)
    : load
      ? await runLoadScenarios(harness, {
          temporary,
          output: resolve(process.env.NUTRIPLAN_LOAD_OUTPUT!),
          scenario: process.env.NUTRIPLAN_LOAD_SCENARIO as LoadScenario,
          vus: Number(process.env.NUTRIPLAN_LOAD_VUS ?? 1),
          jwtSecret: fixtureEnv.JWT_SECRET,
          cache: process.env.NUTRIPLAN_LOAD_CACHE === 'warm' ? 'warm' : 'cold',
          verify: process.env.NUTRIPLAN_LOAD_VERIFY === 'true',
          stripeMock: loadStripeMock,
          trace: process.env.NUTRIPLAN_LOAD_TRACE === 'true',
          project,
          compose,
          execute: executeCompose,
        })
      : e2e
        ? await runBrowserScenarios(harness, {
            temporary,
            output: resolve(process.env.NUTRIPLAN_E2E_OUTPUT!),
            wsEndpoint: `ws://127.0.0.1:${proxy.NetworkSettings.Ports['3000/tcp'][0].HostPort}/`,
            rehearsal,
          })
        : await runSystemScenarios(harness);
  const observability = monitoring
    ? await monitoring.capture(resolve(process.env.NUTRIPLAN_LOAD_OUTPUT!))
    : undefined;
  const backupEvidence = production
    ? await verifyBusinessBackup({ project, envFile: join(temporary, 'fixture.env'), sql })
    : undefined;
  log('HTTPS business scenarios and real event workers passed');
  const infrastructure = production
    ? Object.fromEntries(
        ['postgres', 'redis', 'migrations', 'tls-proxy'].map((name) => {
          const ids = compose(['ps', '-aq', name]);
          const container = JSON.parse(run('docker', ['inspect', ids]))[0];
          return [
            name,
            {
              image: rendered.services[name].image,
              imageId: container.Image,
              restart: container.HostConfig.RestartPolicy.Name,
              mounts: container.Mounts.map(
                (mount: { Type: string; Destination: string; RW: boolean }) => ({
                  type: mount.Type,
                  target: mount.Destination,
                  readWrite: mount.RW,
                }),
              ),
            },
          ];
        }),
      )
    : undefined;
  report = {
    mode: chaos ? 'resilience' : load ? 'load' : e2e ? 'browser' : 'production-smoke',
    date: new Date().toISOString(),
    ...(production
      ? { startedAt, elapsedMs: Math.round(performance.now() - startedClock), infrastructure }
      : {}),
    project,
    scope: load
      ? 'Eight real services and workers with production Compose resources. Gateway/recommendations use NODE_ENV=test and a guarded rate-limit profile. All networks internal. Fixture setup uses local HTTP, k6 measures HTTPS through Nginx. No real provider keys or user data.'
      : 'All eight real application entrypoints and workers in production Compose + TLS. Fresh private PostgreSQL/Redis. Controlled HTTPS Stripe endpoint for real SDK, ORS existing mock; no real providers or user data.',
    ...(rehearsal
      ? {
          rehearsalProviders: {
            stripe: 'isolated HTTPS fixture',
            groq: 'isolated HTTPS fixture',
            email: 'isolated Mailpit',
            routing: 'ORS mock',
          },
        }
      : {}),
    runtime,
    ...(production
      ? {
          task: 'I-130',
          frontend: frontendEvidence,
          backup: backupEvidence,
          freshProjectAndVolumes: true,
        }
      : {}),
    ...(chaos
      ? {
          sources: sourceEvidence,
          productionRateLimits: true,
          providers: {
            stripe: 'isolated HTTPS fixture',
            groq: 'isolated HTTPS fixture',
            email: 'noop',
          },
        }
      : {}),
    migrationCounts: after,
    ...(!e2e && !load ? { migrationsIdempotent: true } : { freshMigrationsApplied: true }),
    databasesPublishedPorts: 0,
    httpsCertificateValidated: !load,
    scenarios,
    ...(observability ? { observability } : {}),
    requests,
  };
} catch (error) {
  failures.push(error);
  if (production && stackCreated) {
    try {
      failureDiagnostics =
        compose(['ps', '-a', '--format', 'json']) +
        '\n' +
        compose([
          'logs',
          '--no-log-prefix',
          '--no-color',
          '--tail',
          '30',
          ...productionApps,
          'postgres',
          'redis',
          'tls-proxy',
        ]);
      for (const [key, value] of Object.entries(fixtureEnv))
        if (/PASSWORD|SECRET|TOKEN|KEY/.test(key) && value)
          failureDiagnostics = failureDiagnostics.replaceAll(value, '[redacted]');
    } catch {
      failureDiagnostics = 'Failed to collect diagnostics before cleanup';
    }
  }
  if (load && stackCreated) {
    try {
      let diagnostics =
        compose(['ps', '-a', '--format', 'json']) +
        '\n' +
        compose(['logs', '--no-log-prefix', '--no-color', '--tail', '60', 'postgres']);
      for (const [key, value] of Object.entries(fixtureEnv))
        if (/PASSWORD|SECRET|TOKEN|KEY/.test(key) && value)
          diagnostics = diagnostics.replaceAll(value, '[redacted]');
      await writeFile(
        resolve(process.env.NUTRIPLAN_LOAD_OUTPUT!, 'startup-diagnostics.txt'),
        diagnostics,
      );
    } catch {
      /* Keep the original error and proceed to cleanup. */
    }
  }
} finally {
  cleaningUp = true;
  agent?.destroy();
  if (monitoring)
    try {
      monitoring.stop();
    } catch (error) {
      failures.push(error);
    }
  if (stackCreated)
    try {
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
    } catch (error) {
      failures.push(error);
    }
  for (const image of tagged)
    try {
      if (spawnSync('docker', ['image', 'inspect', image], { env, stdio: 'ignore' }).status !== 0)
        continue;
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
if ((chaos || production) && failures.length) {
  const messages = failures.map((error) =>
    error instanceof Error ? error.message : String(error),
  );
  let serialized = JSON.stringify(
    {
      task: production ? 'I-130' : 'I-127',
      mode: production ? 'production-smoke' : 'resilience',
      date: new Date().toISOString(),
      project,
      passed: false,
      cleanupAttempted: true,
      requests,
      scenarios: resilienceEvidence,
      errors: messages,
      ...(production ? { diagnostics: failureDiagnostics } : {}),
    },
    null,
    2,
  );
  for (const [key, value] of Object.entries(fixtureEnv))
    if (/PASSWORD|SECRET|TOKEN|KEY/.test(key) && value)
      serialized = serialized.replaceAll(value, '[redacted]');
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, serialized + '\n', { flag: 'wx' });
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
