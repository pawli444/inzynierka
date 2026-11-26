import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { chown, writeFile, readFile } from 'node:fs/promises';
import { cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';
import { issueAccessToken } from '../../libs/common/src/security/access-token.ts';
import { productionApps } from '../security/production-compose.ts';
import type { SystemHarness } from '../security/system-scenarios.ts';
import type { LoadFixture, LoadUser } from '../../load-tests/types.ts';
import { loadRunnerIdentity } from './compose.ts';
import {
  startResourceSampling,
  prepareQuerySampling,
  finishQuerySampling,
  collectEventLoops,
} from './profiler.ts';

export type LoadScenario = 'smoke' | 'load' | 'generate' | 'stress' | 'spike';
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
function fixtureId(key: string) {
  const hash = createHash('sha256')
    .update('nutriplan-load-v1:' + key)
    .digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export async function runLoadScenarios(
  harness: SystemHarness,
  options: {
    temporary: string;
    output: string;
    scenario: LoadScenario;
    vus: number;
    jwtSecret: string;
    cache: 'cold' | 'warm';
    verify: boolean;
    stripeMock: boolean;
    trace: boolean;
    project: string;
    compose(args: string[]): string;
    execute(args: string[]): Promise<number | null>;
  },
) {
  const { api, sql } = harness,
    { compose } = options;
  const cacheCounters = () => {
    const counts: Record<string, number> = {};
    for (const line of compose([
      'logs',
      '--no-log-prefix',
      '--no-color',
      'recommendations-service',
    ]).split('\n')) {
      try {
        const event: unknown = JSON.parse(line).event;
        if (typeof event === 'string' && /^pool_cache_[a-z_]+$/.test(event))
          counts[event] = (counts[event] ?? 0) + 1;
      } catch {
        /* Only structured cache telemetry is retained. */
      }
    }
    return counts;
  };
  const invalidationState = () =>
    JSON.parse(
      compose([
        'exec',
        '-T',
        'api-gateway',
        'node',
        '--input-type=module',
        '-e',
        `import Redis from'ioredis';const r=new Redis(process.env.REDIS_URL,{maxRetriesPerRequest:1});const result=[];for(const stream of ['events:menu.updated','events:user.profile.updated']){const raw=await r.xinfo('GROUPS',stream);const rows=raw.map(fields=>Object.fromEntries(Array.from({length:fields.length/2},(_,i)=>[fields[i*2],fields[i*2+1]])));const group=rows.find(g=>g.name==='recommendations-cache-v1');result.push({stream,pending:group?.pending??null,lag:group?.lag??null})}await r.quit();console.log(JSON.stringify(result));`,
      ]),
    ) as { stream: string; pending: number | null; lag: number | null }[];
  compose([
    'exec',
    '-T',
    'menu-service',
    './node_modules/.bin/tsx',
    'services/menu-service/prisma/seed.ts',
  ]);
  const credentials = {
    email: `load-${randomUUID()}@example.test`,
    password: `Load-${randomBytes(16).toString('hex')}Aa1!`,
    firstName: 'Load',
    lastName: 'Test',
  };
  // Normalize before any catalogue fetch; foreign keys cascade to meal composition.
  sql(
    'menu',
    `WITH normalized AS (SELECT id,md5('nutriplan-load-v1:'||slug) AS h FROM "Meal")
UPDATE "Meal" m SET id=substr(n.h,1,8)||'-'||substr(n.h,9,4)||'-4'||substr(n.h,14,3)||'-8'||substr(n.h,18,3)||'-'||substr(n.h,21,12)
FROM normalized n WHERE m.id=n.id;`,
  );
  const seed = (
    await api('/api/v1/auth/register', { method: 'POST', status: 201, body: credentials })
  ).data.data.user;
  const session = (
    await api('/api/v1/auth/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    })
  ).data.data;
  const profile = (
    await api('/api/v1/users/me/profile', {
      method: 'POST',
      status: 201,
      token: session.accessToken,
      body: {
        sex: 'MALE',
        birthDate: '1995-06-15',
        heightCm: 180,
        weightKg: 80,
        activityLevel: 'MODERATE',
        goal: 'MAINTENANCE',
        weeklyBudgetPln: 90000,
      },
    })
  ).data.data;
  await api('/api/v1/users/me/addresses', {
    method: 'POST',
    status: 201,
    token: session.accessToken,
    body: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
  });
  const requestedCount =
    options.scenario === 'smoke'
      ? 4
      : options.scenario === 'generate'
        ? options.vus
        : options.scenario === 'spike'
          ? 1000
          : options.scenario === 'stress'
            ? 500
            : 100;
  const count = options.verify ? Math.max(3, requestedCount) : requestedCount;
  const accounts: LoadUser[] = [];
  const clones = Array.from({ length: count }, (_, index) => ({
    id: fixtureId(`user:${index}`),
    profileId: fixtureId(`profile:${index}`),
    addressId: fixtureId(`address:${index}`),
    eventId: fixtureId(`event:${index}`),
    email: `load-${index}@example.test`,
  }));
  if (clones.length) {
    const values = clones
      .map(
        (row) =>
          `(${[row.id, row.profileId, row.addressId, row.eventId, row.email].map(quote).join(',')})`,
      )
      .join(',');
    const table = `(VALUES ${values}) AS v(id,profile_id,address_id,event_id,email)`;
    sql(
      'users',
      `BEGIN;
INSERT INTO "User" (id,email,"passwordHash","firstName","lastName","updatedAt")
 SELECT v.id,v.email,u."passwordHash",'Load','Test',NOW() FROM "User" u CROSS JOIN ${table} WHERE u.id=${quote(seed.id)};
INSERT INTO "NutritionProfile" (id,"userId",sex,"birthDate","heightCm","weightKg","activityLevel",goal,bmr,tdee,"targetCalories","targetProteinG","targetCarbsG","targetFatG","weeklyBudgetPln","updatedAt")
 SELECT v.profile_id,v.id,p.sex,p."birthDate",p."heightCm",p."weightKg",p."activityLevel",p.goal,p.bmr,p.tdee,p."targetCalories",p."targetProteinG",p."targetCarbsG",p."targetFatG",p."weeklyBudgetPln",NOW()
 FROM "NutritionProfile" p CROSS JOIN ${table} WHERE p."userId"=${quote(seed.id)};
INSERT INTO "Address" (id,"userId",street,city,"postalCode","isDefault")
 SELECT v.address_id,v.id,'Testowa 1','Warszawa','00-001',true FROM ${table};
INSERT INTO "OutboxEvent" (id,"aggregateId",sequence,type,payload)
 SELECT v.event_id,v.id,1,'user.registered',jsonb_build_object('eventId',v.event_id,'type','user.registered','version',1,'occurredAt',${quote(new Date().toISOString())},'correlationId',v.event_id,'producer','users-service','payload',jsonb_build_object('userId',v.id,'email',v.email,'firstName','Load')) FROM ${table};
COMMIT;`,
    );
    accounts.push(
      ...clones.map((row) => ({
        id: row.id,
        email: row.email,
        addressId: row.addressId,
        password: credentials.password,
        token: '',
      })),
    );
  }
  // Start measurements after registration projections have settled, not during seeding.
  const registrationIds = sql(
    'users',
    `SELECT id FROM "OutboxEvent" WHERE type='user.registered'`,
  ).split('\n');
  if (
    registrationIds.length !== count + 1 ||
    registrationIds.some((id) => !/^[a-f0-9-]{36}$/.test(id))
  )
    throw new Error('Invalid seeded registration events');
  const pendingQuery = `SELECT count(*) FROM "OutboxEvent" WHERE status='PENDING'`;
  const processedQuery = `SELECT count(*) FROM "ProcessedEvent" WHERE "eventId" IN (${registrationIds.map(quote).join(',')})`;
  const deadline = Date.now() + 120000;
  while (
    Number(sql('users', pendingQuery)) !== 0 ||
    Number(sql('notifications', processedQuery)) !== count + 1
  ) {
    if (Date.now() > deadline) throw new Error('Fixture registration projections did not settle');
    await new Promise((done) => setTimeout(done, 500));
  }
  let invalidations = invalidationState();
  while (
    Number(sql('menu', pendingQuery)) !== 0 ||
    invalidations.some((row) => row.pending !== 0 || row.lag !== 0)
  ) {
    if (Date.now() > deadline) throw new Error('Fixture cache invalidations did not settle');
    await new Promise((done) => setTimeout(done, 500));
    invalidations = invalidationState();
  }
  const weekStart = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  if (options.cache === 'warm') {
    const firstToken = issueAccessToken({ id: accounts[0].id, role: 'CLIENT' }, options.jwtSecret);
    await api('/api/v1/meals?page=1&limit=20', { token: firstToken });
    // Pool cache keys contain userId. Warm the actual generator clients, not the auxiliary seed.
    const warmed = options.verify
      ? accounts.slice(0, 3)
      : ['smoke', 'generate'].includes(options.scenario)
        ? accounts
        : [];
    for (const account of warmed)
      await api('/api/v1/meal-plans/generate', {
        method: 'POST',
        status: 201,
        body: { weekStart },
        token: issueAccessToken({ id: account.id, role: 'CLIENT' }, options.jwtSecret),
      });
  }
  // Production JWT duration remains 15 minutes. Issue immediately before each scenario.
  for (const account of accounts)
    account.token = issueAccessToken({ id: account.id, role: 'CLIENT' }, options.jwtSecret);
  const fixture: LoadFixture = { users: accounts, weekStart };
  const usersFile = join(options.temporary, 'load-users.json');
  await writeFile(usersFile, JSON.stringify(fixture), {
    mode: 0o600,
  });
  if (process.getuid?.() === 0) {
    const { uid, gid } = loadRunnerIdentity();
    // Docker mounts these paths directly. The load generator still runs as a non-root user.
    await Promise.all([chown(usersFile, uid, gid), chown(options.output, uid, gid)]);
  }
  const cacheBefore = cacheCounters();
  if (options.trace) prepareQuerySampling(sql);
  const stopSampling = options.trace
    ? startResourceSampling(options.project, options.output)
    : undefined;
  const started = Date.now();
  let exitCode: number | null;
  let ended: number;
  let samplingErrors: string[] = [];
  try {
    exitCode = await options.execute([
      'run',
      '--rm',
      '--no-deps',
      'fixture-k6',
      'run',
      '--summary-mode',
      'full',
      '--env',
      `GENERATION_VUS=${options.vus}`,
      '--env',
      `WEEK_START=${weekStart}`,
      '--env',
      `WORKLOAD_PROFILE=${options.scenario}`,
      `/scripts/${options.verify ? 'verify' : options.scenario}.ts`,
    ]);
  } finally {
    ended = Date.now();
    if (stopSampling) samplingErrors = await stopSampling();
  }
  const durationMs = ended - started;
  if (options.trace) {
    await finishQuerySampling(sql, options.output);
    await collectEventLoops(compose, options.output, started, ended);
  }
  const cacheAfter = cacheCounters();
  const audit: {
    service: string;
    observedProcesses: number;
    externalAttempts: number;
    mockAttempts: number;
  }[] = [];
  for (const service of productionApps) {
    const rows = JSON.parse(
      compose([
        'exec',
        '-T',
        service,
        'node',
        '--input-type=module',
        '-e',
        `import{readdirSync,readFileSync}from'node:fs';console.log(JSON.stringify(readdirSync('/tmp').filter(f=>/^nutriplan-network-.*\\.json$/.test(f)).map(f=>JSON.parse(readFileSync('/tmp/'+f,'utf8')))))`,
      ]),
    ) as { application: boolean; externalAttempts: number; mockAttempts: number }[];
    if (!rows.some((row) => row.application))
      throw new Error(`Application network observer missing: ${service}`);
    audit.push({
      service,
      observedProcesses: rows.length,
      externalAttempts: rows.reduce((sum, row) => sum + row.externalAttempts, 0),
      mockAttempts: rows.reduce((sum, row) => sum + row.mockAttempts, 0),
    });
  }
  const externalAttempts = audit.reduce((sum, row) => sum + row.externalAttempts, 0);
  const purchases = options.stripeMock
    ? {
        succeededPayments: Number(
          sql('payments', `SELECT count(*) FROM "Payment" WHERE status='SUCCEEDED'`),
        ),
        confirmedOrders: Number(
          sql('orders', `SELECT count(*) FROM "Order" WHERE status='CONFIRMED'`),
        ),
        stripeNetworkAttempts: audit.find((row) => row.service === 'payments-service')!
          .mockAttempts,
      }
    : undefined;
  const metadata = {
    scenario: options.scenario,
    verificationOnly: options.verify,
    vus: options.scenario === 'generate' ? options.vus : undefined,
    cacheInitialState: options.cache,
    cacheScope: 'Redis recommendation pool; DB/OS caches are not flushed',
    cacheEventsDuringMeasurement: Object.fromEntries(
      Object.entries(cacheAfter).map(([name, count]) => [name, count - (cacheBefore[name] ?? 0)]),
    ),
    seededRegistrationsProcessedBeforeMeasurement: registrationIds.length,
    cacheInvalidationsSettledBeforeMeasurement: invalidations,
    users: count,
    auxiliarySeedUsers: 1,
    deterministicFixtureVersion: 'nutriplan-load-v1',
    durationMs,
    measurementStartedAt: started,
    measurementEndedAt: ended,
    profiling: { enabled: options.trace, samplingErrors },
    exitCode,
    externalAttempts,
    networkAudit: audit,
    hardware: {
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
      kernel: release(),
    },
    catalog: {
      meals: Number(sql('menu', 'SELECT count(*) FROM "Meal" WHERE "isAvailable"=true')),
      ingredients: Number(sql('menu', 'SELECT count(*) FROM "Ingredient"')),
      menuVersion: Number(sql('menu', 'SELECT version FROM "MenuState" WHERE id=1')),
      sha256: createHash('sha256')
        .update(await readFile('data/meals.csv'))
        .digest('hex'),
      normalizedInputSha256: createHash('sha256')
        .update(
          sql(
            'menu',
            `SELECT json_agg(row_to_json(m) ORDER BY m.slug) FROM (SELECT id,slug,category,calories,"proteinG","carbsG","fatG","pricePln","weightG" FROM "Meal") m`,
          ),
        )
        .digest('hex'),
    },
    targets: {
      calories: profile.targetCalories,
      proteinG: profile.targetProteinG,
      fatG: profile.targetFatG,
      carbsG: profile.targetCarbsG,
      weeklyBudgetPln: 90000,
    },
    rates: {
      profile: 'load',
      globalAndGenerationMax: 1000000,
      standardGlobalMax: 100,
      standardGenerationMax: 10,
      globalWindowSeconds: 900,
      generationWindowSeconds: 3600,
      productionRejectsProfile: true,
    },
    jwtLifetimeSeconds: 900,
    preparedSessionsForLoad: options.scenario !== 'smoke' || options.verify,
    databaseConnections: JSON.parse(
      sql(
        'users',
        `SELECT json_agg(s) FROM (SELECT datname,count(*) AS connections FROM pg_stat_activity WHERE datname IS NOT NULL GROUP BY datname ORDER BY datname) s`,
      ),
    ),
    postgresMaxConnections: Number(sql('users', 'SHOW max_connections')),
    generatorDeclaredLimits: { cpu: 2, memoryBytes: 2147483648 },
    solver: {
      implementation: 'worker_threads per request, no extra load-test optimizer shortcut',
      maxConcurrentRequests: options.verify
        ? 2
        : options.scenario === 'generate'
          ? options.vus
          : options.scenario === 'smoke'
            ? 1
            : 0,
    },
    providers: {
      stripe: options.stripeMock ? 'in-process mock' : 'private HTTPS fixture',
      groq: 'disabled; not in workload',
      ors: 'existing mock',
      email: 'noop',
    },
    purchases,
    summaryFile: 'summary.json',
  };
  await writeFile(join(options.output, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
  if (externalAttempts)
    throw new Error('External provider request attempted during isolated load test');
  if (
    options.cache === 'warm' &&
    (options.verify || ['smoke', 'generate'].includes(options.scenario)) &&
    (metadata.cacheEventsDuringMeasurement.pool_cache_hit ?? 0) < (options.verify ? 2 : 1)
  )
    throw new Error('Warm-cache protocol invalid: expected measured cache hits');
  if (exitCode !== 0)
    throw new Error(`k6 exited ${exitCode}; measurements and failed thresholds retained`);
  if (
    purchases &&
    (purchases.confirmedOrders === 0 ||
      purchases.confirmedOrders !== purchases.succeededPayments ||
      purchases.stripeNetworkAttempts !== 0)
  )
    throw new Error('Expected orders confirmed by the saga without Stripe network requests');
  return metadata;
}
