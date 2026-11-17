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
import { runLoadScenarios, type LoadScenario } from './load/scenarios.ts';

if (process.argv.slice(2).some((arg) => !['--build', '--e2e', '--load'].includes(arg)))
  throw new Error(
    'Usage: node --import tsx scripts/security-system-smoke.ts [--build] [--e2e|--load]',
  );
const e2e = process.argv.includes('--e2e');
const load = process.argv.includes('--load');
if (e2e && load) throw new Error('Select a single system-test mode');
const imageRelease = e2e ? process.env.NUTRIPLAN_E2E_IMAGE_RELEASE : undefined;
if (imageRelease && !/^\d{4}\.\d{2}\.\d{2}-e2e-[a-f0-9]{8}$/.test(imageRelease))
  throw new Error('Unsafe E2E image release');
const id = randomUUID().slice(0, 8),
  project = `${load ? 'nutriplan-load' : 'nutriplan-system-smoke'}-${id}`;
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
])
  if (process.env[key]) env[key] = process.env[key];
const failures: unknown[] = [],
  tagged: string[] = [],
  requests: { method: string; path: string; status: number }[] = [];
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
  ...(load ? [join(temporary, 'load.yml')] : []),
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
  if (!/^(nutriplan-system-smoke|nutriplan-load)-[a-f0-9]{8}$/.test(project))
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
      }),
    );
  }
  const rendered = JSON.parse(
    compose([...(load ? ['--profile', 'load-generator'] : []), 'config', '--format', 'json']),
  );
  const validationConfig = structuredClone(rendered);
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
            `nutriplan-${name}:latest`,
            rendered.services[name].image,
          ]),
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
      nodeEnv: container.Config.Env.find((entry: string) => entry.startsWith('NODE_ENV='))?.slice(
        9,
      ),
      rateLimitProfile: container.Config.Env.find((entry: string) =>
        entry.startsWith('RATE_LIMIT_PROFILE='),
      )?.slice(19),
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
  const scenarios = load
    ? await runLoadScenarios(harness, {
        temporary,
        output: resolve(process.env.NUTRIPLAN_LOAD_OUTPUT!),
        scenario: process.env.NUTRIPLAN_LOAD_SCENARIO as LoadScenario,
        vus: Number(process.env.NUTRIPLAN_LOAD_VUS ?? 1),
        jwtSecret: fixtureEnv.JWT_SECRET,
        cache: process.env.NUTRIPLAN_LOAD_CACHE === 'warm' ? 'warm' : 'cold',
        verify: process.env.NUTRIPLAN_LOAD_VERIFY === 'true',
        compose,
        execute: executeCompose,
      })
    : e2e
      ? await runBrowserScenarios(harness, {
          temporary,
          output: resolve(process.env.NUTRIPLAN_E2E_OUTPUT!),
          wsEndpoint: `ws://127.0.0.1:${proxy.NetworkSettings.Ports['3000/tcp'][0].HostPort}/`,
        })
      : await runSystemScenarios(harness);
  log('HTTPS business scenarios and real event workers passed');
  report = {
    mode: load ? 'load' : e2e ? 'browser' : 'production-smoke',
    date: new Date().toISOString(),
    project,
    scope: load
      ? 'Eight real services and workers with production Compose resources. Gateway/recommendations use NODE_ENV=test and a guarded rate-limit profile. All networks internal. Fixture setup uses local HTTP, k6 measures HTTPS through Nginx. No real provider keys or user data.'
      : 'All eight real application entrypoints and workers in production Compose + TLS. Fresh private PostgreSQL/Redis. Controlled HTTPS Stripe endpoint for real SDK, ORS existing mock, email noop; no real providers or user data.',
    runtime,
    migrationCounts: after,
    ...(!e2e && !load ? { migrationsIdempotent: true } : { freshMigrationsApplied: true }),
    databasesPublishedPorts: 0,
    httpsCertificateValidated: !load,
    scenarios,
    requests,
  };
} catch (error) {
  failures.push(error);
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
