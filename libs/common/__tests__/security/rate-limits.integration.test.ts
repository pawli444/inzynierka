import express, { Router, type Express } from 'express';
import { createServer, type Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import request from 'supertest';
import { jest } from '@jest/globals';
import { createRedisRateLimiter, issueAccessToken } from '../../src/index.ts';
import { createGatewayApp } from '../../../../services/api-gateway/src/app.ts';
import { createUsersApp } from '../../../../services/users-service/src/app.ts';
import { createAuthRouter } from '../../../../services/users-service/src/auth/routes.ts';
import { createPasswordRouter } from '../../../../services/users-service/src/auth/passwords.ts';
import { createLoginProtection } from '../../../../services/users-service/src/auth/protection.ts';
import { createUsersDatabase } from '../../../../services/users-service/src/database.ts';
import { createRecommendationsApp } from '../../../../services/recommendations-service/src/app.ts';
import { createPaymentsApp } from '../../../../services/payments-service/src/app.ts';
import type { UsersConfig } from '../../../../services/users-service/src/config/env.ts';

const run = randomUUID().replaceAll('-', '');
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380';
const admin = new Redis(redisUrl);
const db = createUsersDatabase(
  process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
);
const logger = { info() {}, error() {}, warn() {} };
const config: UsersConfig = {
  port: 3001,
  serviceName: 'users-service',
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl: '',
  redisUrl: '',
  jwtSecret: 'rate-limit-audit-test-secret-32-characters',
  serviceToken: 'rate-limit-audit-service-token-32-characters',
  allowedOrigins: [],
  jsonBodyLimit: '100kb',
  bcryptRounds: 12,
  refreshTokenDays: 7,
};
const clients: Redis[] = [];
const servers: Server[] = [];
let namespace: string;
const client = () => {
  const connection = new Redis(redisUrl, { keyPrefix: namespace });
  clients.push(connection);
  return connection;
};
beforeEach(() => {
  namespace = `audit-limits:${run}:${randomUUID()}:`;
});
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  );
  await Promise.all(clients.splice(0).map((connection) => connection.quit()));
  const keys = await admin.keys(`${namespace}*`);
  if (keys.length) await admin.del(...keys);
});
afterAll(async () => {
  const users = await db.user.findMany({
    where: { email: { endsWith: `@${run}.example.test` } },
    select: { id: true },
  });
  await db.outboxEvent.deleteMany({ where: { aggregateId: { in: users.map((user) => user.id) } } });
  await db.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  await Promise.all([db.$disconnect(), admin.quit()]);
});
function gateway(redis: Redis, usersUrl = 'http://127.0.0.1:1') {
  return createGatewayApp({
    redis,
    logger,
    config: {
      ...config,
      healthTimeoutMs: 10,
      services: {
        users: usersUrl,
        menu: usersUrl,
        orders: usersUrl,
        recommendations: usersUrl,
        payments: usersUrl,
        notifications: usersUrl,
        delivery: usersUrl,
      },
    },
  });
}
async function serve(app: Express) {
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  return `http://127.0.0.1:${address.port}`;
}
async function usersGateway() {
  const redis = client();
  const protection = createLoginProtection(redis);
  const router = Router();
  router.use(await createAuthRouter(db, config, logger, protection));
  router.use(createPasswordRouter(db, config, protection));
  return gateway(redis, await serve(createUsersApp({ config, authRouter: router, logger })));
}
function headers(response: { headers: Record<string, string> }, max: number, window: number) {
  expect(response.headers['ratelimit-limit']).toBe(String(max));
  expect(Number(response.headers['ratelimit-remaining'])).toBeGreaterThanOrEqual(0);
  expect(Number(response.headers['ratelimit-reset'])).toBeGreaterThan(0);
  expect(Number(response.headers['ratelimit-reset'])).toBeLessThanOrEqual(window);
}

it('shares the global IP quota across gateway instances and restart despite forged forwarding headers', async () => {
  const instances = [gateway(client()), gateway(client())];
  for (let index = 0; index < 100; index++) {
    const response = await request(instances[index % 2])
      .get('/api/v1/orders')
      .set('X-Forwarded-For', `203.0.113.${index + 1}`)
      .set('Forwarded', `for=198.51.100.${index + 1}`)
      .set('X-Real-IP', `192.0.2.${index + 1}`)
      .expect(401);
    headers(response, 100, 900);
    expect(response.headers['ratelimit-remaining']).toBe(String(99 - index));
  }
  const blocked = await request(gateway(client()))
    .get('/api/v1/orders')
    .set('X-Forwarded-For', '10.1.2.3')
    .expect(429);
  headers(blocked, 100, 900);
  expect(blocked.headers['retry-after']).toBe(blocked.headers['ratelimit-reset']);
  const keys = await admin.keys(`${namespace}rate-limit:gateway:*`);
  expect(keys).toHaveLength(1);
  expect(await admin.get(keys[0])).toBe('101');
});

it.each([
  ['login', 5, 401],
  ['register', 3, 201],
  ['password-reset/request', 3, 202],
] as const)(
  'enforces /auth/%s through the real gateway and a newly created users instance',
  async (action, max, accepted) => {
    const instances = [await usersGateway(), await usersGateway()];
    const email = `limits@${run}.example.test`;
    const payload = (index: number) =>
      action === 'register'
        ? {
            email: `register-${index}@${run}.example.test`,
            password: 'TestoweHaslo123!ABC',
            firstName: 'Jan',
            lastName: 'Test',
          }
        : action === 'login'
          ? { email: index % 2 ? email.toUpperCase() : email, password: 'WrongPassword123!' }
          : { email: index % 2 ? `  ${email.toUpperCase()}  ` : email };
    for (let index = 0; index < max; index++) {
      const response = await request(instances[index % 2])
        .post(`/api/v1/auth/${action}`)
        .set('X-Forwarded-For', `198.51.100.${index + 1}`)
        .send(payload(index))
        .expect(accepted);
      headers(response, max, action === 'login' ? 900 : 3600);
      expect(response.headers['ratelimit-remaining']).toBe(String(max - index - 1));
    }
    const blocked = await request(await usersGateway())
      .post(`/api/v1/auth/${action}`)
      .set('X-Forwarded-For', '203.0.113.99')
      .send(payload(max))
      .expect(429);
    headers(blocked, max, action === 'login' ? 900 : 3600);
    expect(blocked.headers['retry-after']).toBe(blocked.headers['ratelimit-reset']);
    if (action === 'register') {
      expect(await db.user.count({ where: { email: { endsWith: `@${run}.example.test` } } })).toBe(
        3,
      );
    } else {
      const other = { ...payload(0), email: `other@${run}.example.test` };
      // Login is scoped to IP + email; reset is scoped to normalized email.
      await request(instances[0]).post(`/api/v1/auth/${action}`).send(other).expect(accepted);
    }
  },
);

const costly = [
  { kind: 'plans', path: '/api/v1/meal-plans/generate', max: 10, prefix: 'plan-generation' },
  {
    kind: 'ai',
    path: `/api/v1/ai/conversations/${randomUUID()}/messages`,
    max: 20,
    prefix: 'ai-messages',
  },
  { kind: 'payments', path: '/api/v1/payments/checkout', max: 10, prefix: 'payments:checkout' },
];
it.each(costly)(
  'shares the $kind user quota across instances, token renewal and client IP changes',
  async ({ kind, path, max, prefix }) => {
    const userId = randomUUID();
    const ownedPlan = jest.fn(async () => ({ userId }));
    const business = jest.fn(() => {
      throw new Error('Invalid request must not reach a business operation');
    });
    const poison = new Proxy(business, { get: () => business }) as never;
    const serviceConfig = {
      ...config,
      usersUrl: 'http://users.test',
      menuUrl: 'http://menu.test',
      ordersUrl: 'http://orders.test',
      stripeSecretKey: 'unused',
      successUrl: 'http://frontend.test/success',
      cancelUrl: 'http://frontend.test/cancel',
    };
    const build = () =>
      kind === 'payments'
        ? createPaymentsApp({
            config: serviceConfig,
            db: poison,
            redis: client(),
            stripe: poison,
            logger,
          })
        : createRecommendationsApp({
            config: serviceConfig,
            db: kind === 'ai' ? ({ mealPlan: { findUnique: ownedPlan } } as never) : poison,
            redis: client(),
            aiProvider: { complete: business },
            fetchImpl: business,
          });
    const instances = [build(), build()];
    const send = (app: Express, index: number, owner = userId) =>
      request(app)
        .post(path)
        .auth(issueAccessToken({ id: owner, role: 'CLIENT' }, config.jwtSecret), { type: 'bearer' })
        .set('X-Forwarded-For', `203.0.113.${index + 1}`)
        .send({});
    for (let index = 0; index < max; index++) {
      const response = await send(instances[index % 2], index).expect(400);
      headers(response, max, 3600);
      expect(response.headers['ratelimit-remaining']).toBe(String(max - index - 1));
    }
    const blocked = await send(build(), max).expect(429);
    expect(blocked.headers['retry-after']).toBe(blocked.headers['ratelimit-reset']);
    await send(instances[0], 0, randomUUID()).expect(400);
    expect(business).not.toHaveBeenCalled();
    const digest = createHash('sha256').update(userId).digest('hex');
    expect(await admin.get(`${namespace}rate-limit:${prefix}:${digest}`)).toBe(String(max + 1));
    if (kind === 'ai') {
      const restarted = build();
      const token = issueAccessToken({ id: userId, role: 'CLIENT' }, config.jwtSecret);
      await request(restarted)
        .post(`/api/v1/ai/conversations/${randomUUID()}/messages`)
        .auth(token, { type: 'bearer' })
        .send({})
        .expect(429);
      await request(restarted)
        .get(
          `/api/v1/meal-plans/${randomUUID()}/explanation?narrative=true&externalProcessingAccepted=true`,
        )
        .auth(token, { type: 'bearer' })
        .expect(429);
      expect(business).not.toHaveBeenCalled();
      expect(ownedPlan).toHaveBeenCalledTimes(1);
    }
  },
);

it('increments one Redis window atomically under concurrency and resets only when the key expires', async () => {
  const build = () => {
    const app = express();
    app.use(
      createRedisRateLimiter({
        redis: client(),
        max: 10,
        windowMs: 60000,
        keyPrefix: 'concurrent',
        keyGenerator: () => 'same-client',
      }),
    );
    app.get('/', (_req, res) => res.sendStatus(200));
    return app;
  };
  const instances = [build(), build()];
  const results = await Promise.all(
    Array.from({ length: 64 }, (_, index) => request(instances[index % 2]).get('/')),
  );
  expect(results.filter((result) => result.status === 200)).toHaveLength(10);
  expect(results.filter((result) => result.status === 429)).toHaveLength(54);
  const [key] = await admin.keys(`${namespace}rate-limit:concurrent:*`);
  expect(await admin.get(key)).toBe('64');
  expect(await admin.pttl(key)).toBeGreaterThan(0);
  await admin.pexpire(key, 0);
  const renewed = await request(build()).get('/').expect(200);
  expect(renewed.headers['ratelimit-remaining']).toBe('9');
  expect(await admin.get(key)).toBe('1');
});
