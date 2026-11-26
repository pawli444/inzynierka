import { createLogger, issueAccessToken } from '@nutriplan/common';
import { Router } from 'express';
import request from 'supertest';
import { ClientRequest, createServer } from 'node:http';
import { jest } from '@jest/globals';
import { createGatewayApp } from '../src/app.ts';
import { createUsersApp } from '../../users-service/src/app.ts';

const config = {
  nodeEnv: 'test',
  serviceName: 'api-gateway',
  logLevel: 'silent',
  jwtSecret: 'test-secret-that-is-at-least-thirty-two-characters',
  allowedOrigins: ['http://localhost:5173'],
  jsonBodyLimit: '100kb',
  healthTimeoutMs: 10,
  services: {
    users: 'http://users.test',
    menu: 'http://menu.test',
    orders: 'http://orders.test',
    recommendations: 'http://recommendations.test',
    payments: 'http://payments.test',
    notifications: 'http://notifications.test',
    delivery: 'http://delivery.test',
  },
};

const logger = { error() {}, info() {}, warn() {} };

it('logs the same correlation id in the gateway and the users service', async () => {
  const correlationId = '1bd17521-d5e0-4b45-b55d-45a9fbb2da86';
  const path = '/api/v1/auth/login';
  const entries: unknown[] = [];
  const destination = {
    write(line: string) {
      entries.push(JSON.parse(line));
    },
  };
  const route = Router().post(path, (_req, res) => {
    res.status(204).end();
  });
  const users = createUsersApp({
    config,
    authRouter: route,
    logger: createLogger({ service: 'users-service', level: 'info', destination }),
  });
  const upstream = createServer(users);
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No users service port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, users: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger: createLogger({ service: 'api-gateway', level: 'info', destination }),
    });
    await request(app)
      .post(path)
      .set('X-Correlation-Id', correlationId)
      .expect('X-Correlation-Id', correlationId)
      .expect(204);
    for (const service of ['api-gateway', 'users-service']) {
      expect(entries).toContainEqual(
        expect.objectContaining({ service, path, correlationId, statusCode: 204 }),
      );
    }
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('forwards a webhook without JWT preserving every signed body byte', async () => {
  const raw = '{\n  "test": "zażółć", "value":  2\n}\n';
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          same: Buffer.concat(chunks).equals(Buffer.from(raw)),
          signature: req.headers['stripe-signature'],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, payments: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    const response = await request(app)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'signed-body-header')
      .send(raw)
      .expect(200);
    expect(response.body).toEqual({ same: true, signature: 'signed-body-header' });
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('authenticates checkout and forwards its JSON body and the verified user to payments', async () => {
  let upstreamRequests = 0;
  const upstream = createServer((req, res) => {
    upstreamRequests++;
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({ path: req.url, userId: req.headers['x-user-id'], body: JSON.parse(raw) }),
      );
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, payments: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    const path = '/api/v1/payments/checkout';
    const body = { orderId: 'order-fixture' };
    await request(app).post(path).send(body).expect(401);
    expect(upstreamRequests).toBe(0);
    const access = issueAccessToken({ id: 'verified-owner', role: 'CLIENT' }, config.jwtSecret);
    const response = await request(app)
      .post(path)
      .auth(access, { type: 'bearer' })
      .set('X-User-Id', 'forged')
      .send(body)
      .expect(201);
    expect(response.body).toEqual({ path, userId: 'verified-owner', body });
    expect(upstreamRequests).toBe(1);
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('routes private notification preferences and the public unsubscribe action to notifications', async () => {
  const preferences = '/api/v1/users/me/notification-preferences';
  const unsubscribe = '/api/v1/notifications/unsubscribe';
  const upstream = createServer((req, res) => {
    req.resume();
    req.once('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ path: req.url, userId: req.headers['x-user-id'] ?? null }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, notifications: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    await request(app).get(preferences).expect(401);
    await request(app).get(unsubscribe).expect(401);
    const access = issueAccessToken({ id: 'verified-owner', role: 'CLIENT' }, config.jwtSecret);
    await request(app)
      .get(preferences)
      .auth(access, { type: 'bearer' })
      .expect(200, { path: preferences, userId: 'verified-owner' });
    await request(app)
      .post(unsubscribe)
      .send({ token: 'documentation-fixture' })
      .expect(200, { path: unsubscribe, userId: null });
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it.each([
  { service: 'orders', path: '/api/v1/admin/orders/test/status', method: 'patch' },
  { service: 'orders', path: '/api/v1/subscriptions/test/pause', method: 'post' },
  { service: 'orders', path: '/api/v1/subscriptions/test/cancel', method: 'post' },
  { service: 'orders', path: '/api/v1/admin/orders?status=CONFIRMED', method: 'get' },
  { service: 'orders', path: '/api/v1/admin/orders/stats?from=2030-01-15', method: 'get' },
  { service: 'payments', path: '/api/v1/admin/payments', method: 'get' },
  { service: 'payments', path: '/api/v1/admin/payments/test', method: 'get' },
  { service: 'recommendations', path: '/api/v1/admin/benchmarks', method: 'get' },
  {
    service: 'recommendations',
    path: '/api/v1/admin/benchmarks/summary?scenarioId=S2',
    method: 'get',
  },
  { service: 'recommendations', path: '/api/v1/admin/benchmarks/run', method: 'post' },
  { service: 'recommendations', path: '/api/v1/admin/benchmarks/jobs/test', method: 'get' },
  { service: 'notifications', path: '/api/v1/admin/notifications/test/retry', method: 'post' },
  { service: 'delivery', path: '/api/v1/admin/routes/generate', method: 'post' },
  { service: 'delivery', path: '/api/v1/admin/routes/compare?date=2030-01-15', method: 'get' },
  { service: 'delivery', path: '/api/v1/admin/routes/allocate', method: 'post' },
  { service: 'delivery', path: '/api/v1/admin/routes/couriers/test', method: 'put' },
  { service: 'delivery', path: '/api/v1/routes/test/map', method: 'get' },
  { service: 'delivery', path: '/api/v1/deliveries', method: 'get' },
  { service: 'delivery', path: '/api/v1/deliveries/test', method: 'get' },
  { service: 'menu', path: '/api/v1/admin/meals/import/preview', method: 'post' },
  { service: 'menu', path: '/api/v1/admin/meals/import', method: 'post' },
  { service: 'delivery', path: '/api/v1/routes/test/stops/stop/complete', method: 'patch' },
] as const)(
  'authenticates and proxies the administrator $service route with its JSON body',
  async ({ service, path, method }) => {
    const upstream = createServer((req, res) => {
      let body = '';
      req.on('data', (data) => {
        body += data;
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            path: req.url,
            method: req.method,
            role: req.headers['x-user-role'],
            body: JSON.parse(body),
          }),
        );
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    try {
      const app = createGatewayApp({
        config: {
          ...config,
          services: { ...config.services, [service]: `http://127.0.0.1:${address.port}` },
        },
        redis: { eval: jest.fn(async () => [1, 10000]) },
        logger,
      });
      const body = path.includes('/meals/import')
        ? { csv: 'a,b,c\n'.repeat(20000) }
        : {
            status: 'IN_PREPARATION',
            expectedStatus: 'CONFIRMED',
            reason: 'Test forwarding',
          };
      await request(app)[method](path).send(body).expect(401);
      const access = issueAccessToken({ id: 'admin-test', role: 'ADMIN' }, config.jwtSecret);
      const response = await request(app)
        [method](path)
        .auth(access, { type: 'bearer' })
        .send(body)
        .expect(200);
      expect(response.body).toEqual({ path, method: method.toUpperCase(), role: 'ADMIN', body });
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  },
);

describe('API gateway', () => {
  it('keeps liveness healthy while reporting unavailable upstream services', async () => {
    const app = createGatewayApp({
      config,
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
      fetchImpl: async (input) => {
        if (new URL(String(input)).hostname === 'orders.test') throw new Error('not running');
        return new Response(null, { status: 200 });
      },
    });

    await request(app)
      .get('/health')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('degraded');
        expect(body.services).toHaveLength(7);
        expect(body.services.filter(({ status }) => status !== 'ok')).toEqual([
          { service: 'orders', status: 'unavailable' },
        ]);
      });
  });

  it('blocks internal service routes and returns 404', async () => {
    const redis = { eval: jest.fn(async () => [1, 10000]) };
    const app = createGatewayApp({ config, redis, logger });
    await request(app).get('/api/v1/users/internal/private').expect(404);
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('rejects protected endpoints before proxying without a JWT', async () => {
    const app = createGatewayApp({
      config,
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });

    await request(app)
      .get('/api/v1/users/me')
      .expect(401)
      .expect(({ body }) => expect(body.error.code).toBe('UNAUTHORIZED'));
  });

  it('answers with 429 and Retry-After when the shared limit is reached', async () => {
    const app = createGatewayApp({
      config,
      redis: { eval: jest.fn(async () => [101, 1700]) },
      logger,
    });
    await request(app)
      .get('/api/v1/meals')
      .expect(429)
      .expect('Retry-After', '2')
      .expect(({ body }) => expect(body.error.code).toBe('RATE_LIMITED'));
  });
});

it.each(['refresh', 'logout'])('forwards cookie %s without an access JWT', async (operation) => {
  const upstream = createServer((req, res) => {
    expect(req.headers.cookie).toBe('refresh_token=test');
    expect(req.headers['x-forwarded-for']).not.toBe('203.0.113.7');
    expect(req.headers['x-csrf-token']).toBe('signed-token');
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, users: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    await request(app)
      .post(`/api/v1/auth/${operation}`)
      .set('Cookie', 'refresh_token=test')
      .set('X-Forwarded-For', '203.0.113.7')
      .set('X-CSRF-Token', 'signed-token')
      .expect(204);
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('sets the outgoing socket limit for CRUD, plan generation and AI', async () => {
  const upstream = createServer((_req, res) => res.writeHead(204).end());
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const timeout = jest.spyOn(ClientRequest.prototype, 'setTimeout');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, recommendations: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    const access = issueAccessToken({ id: 'fixture', role: 'CLIENT' }, config.jwtSecret);
    for (const [method, path, milliseconds] of [
      ['get', '/api/v1/meal-plans/test', 5000],
      ['post', '/api/v1/meal-plans/generate', 12000],
      ['post', '/api/v1/ai/conversations/test/messages', 20000],
      ['get', '/api/v1/meal-plans/test/explanation?narrative=true', 20000],
      ['get', '/api/v1/meal-plans/test/explanation?narrative=false', 5000],
    ] as const) {
      timeout.mockClear();
      await request(app)[method](path).auth(access, { type: 'bearer' }).expect(204);
      expect(timeout.mock.calls.map(([value]) => value)).toContain(milliseconds);
    }
  } finally {
    timeout.mockRestore();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('returns 503 for stalled CRUD while the gateway keeps handling requests', async () => {
  const upstream = createServer(() => {});
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, menu: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    const received = new Promise<void>((resolve) => upstream.once('request', () => resolve()));
    const stalled = request(app)
      .get('/api/v1/meals')
      .expect(503)
      .expect(({ body }) => expect(body.error.code).toBe('SERVICE_UNAVAILABLE'))
      .then(() => {});
    await received;
    await request(app).get('/api/v1/users/internal/private').expect(404);
    await stalled;
  } finally {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('forwards bounded CSV import bytes without JSON conversion', async () => {
  const csv = '\uFEFFname,description\n"Żółta zupa","A,B"\n'.repeat(4000);
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          same: Buffer.concat(chunks).equals(Buffer.from(csv)),
          type: req.headers['content-type'],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  try {
    const app = createGatewayApp({
      config: {
        ...config,
        services: { ...config.services, menu: `http://127.0.0.1:${address.port}` },
      },
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
    });
    const access = issueAccessToken({ id: 'admin-fixture', role: 'ADMIN' }, config.jwtSecret);
    await request(app)
      .post('/api/v1/admin/meals/import')
      .auth(access, { type: 'bearer' })
      .set('Content-Type', 'text/csv')
      .send(csv)
      .expect(200)
      .expect(({ body }) => expect(body).toEqual({ same: true, type: 'text/csv' }));
    await request(app)
      .post('/api/v1/admin/meals/import')
      .auth(access, { type: 'bearer' })
      .set('Content-Type', 'text/csv')
      .send('x'.repeat(1024 * 1024 + 1))
      .expect(413);
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('keeps every internal service route unreachable, including encoded path segments', async () => {
  const evalSpy = jest.fn(async () => [1, 10000]);
  const app = createGatewayApp({ config, redis: { eval: evalSpy }, logger });
  const access = issueAccessToken({ id: 'admin-fixture', role: 'ADMIN' }, config.jwtSecret);
  const paths = [
    '/internal/users/private/contact',
    '/internal/orders/private',
    '/internal/payments/private',
    '/internal/meal-plans/private',
    '/internal/notifications/preview/WELCOME',
    '/internal/outbox/metrics',
  ];
  for (const prefix of [
    'users',
    'meals',
    'orders',
    'payments',
    'meal-plans',
    'ai',
    'notifications',
    'delivery',
    'routes',
  ]) {
    for (const segment of [
      'internal',
      'INTERNAL',
      '%69nternal',
      '%2569nternal',
      '%2Finternal%2F',
      '%5Cinternal%5C',
    ])
      paths.push(`/api/v1/${prefix}/${segment}/private`);
  }
  for (const path of paths)
    await request(app)
      .get(path)
      .auth(access, { type: 'bearer' })
      .set('X-Service-Token', 'forged')
      .expect(404);
  expect(evalSpy).not.toHaveBeenCalled();
});
