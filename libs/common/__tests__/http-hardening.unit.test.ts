import { issueAccessToken } from '@nutriplan/common';
import request from 'supertest';
import express from 'express';
import { createServer } from 'node:http';
import { jest } from '@jest/globals';
import { apiCors } from '../src/security/http.ts';
import { createUsersApp } from '../../../services/users-service/src/app.ts';
import { createMenuApp } from '../../../services/menu-service/src/app.ts';
import { createOrdersApp } from '../../../services/orders-service/src/app.ts';
import { createPaymentsApp } from '../../../services/payments-service/src/app.ts';
import { createRecommendationsApp } from '../../../services/recommendations-service/src/app.ts';
import { createDeliveryApp } from '../../../services/delivery-service/src/app.ts';
import { createNotificationsApp } from '../../../services/notifications-service/src/app.ts';
import { createGatewayApp } from '../../../services/api-gateway/src/app.ts';
import { createServiceApp } from '../../../templates/service/src/app.ts';

const origin = 'http://localhost:5173';
const config = {
  port: 3000,
  nodeEnv: 'production',
  serviceName: 'hardening-test',
  logLevel: 'silent',
  databaseUrl: 'unused',
  redisUrl: 'unused',
  jwtSecret: 'hardening-jwt-secret-at-least-32-characters',
  serviceToken: 'hardening-service-token-at-least-32-characters',
  allowedOrigins: [origin],
  jsonBodyLimit: '100kb',
  healthTimeoutMs: 20,
  usersUrl: 'http://users.test',
  menuUrl: 'http://menu.test',
  ordersUrl: 'http://orders.test',
  recommendationsUrl: 'http://recommendations.test',
  stripeSecretKey: 'unused',
  successUrl: 'http://localhost/success',
  cancelUrl: 'http://localhost/cancel',
  services: { users: 'http://users.test' },
};
const logger = { error() {}, info() {}, warn() {} };
const noDb = {} as never;
const redis = { eval: jest.fn(async () => [1, 1000]) } as never;
const factories = [
  { name: 'users', create: () => createUsersApp({ config, logger }) },
  { name: 'menu', create: () => createMenuApp({ config, logger }) },
  { name: 'orders', create: () => createOrdersApp({ config, db: noDb }) },
  {
    name: 'payments',
    create: () => createPaymentsApp({ config, db: noDb, redis, stripe: {} as never, logger }),
  },
  { name: 'recommendations', create: () => createRecommendationsApp({ config, db: noDb, redis }) },
  {
    name: 'delivery',
    create: () =>
      createDeliveryApp({
        db: noDb,
        jwtSecret: config.jwtSecret,
        pingRedis: async () => 'PONG',
        allowedOrigins: [origin],
      }),
  },
  {
    name: 'notifications',
    create: () =>
      createNotificationsApp({
        db: noDb,
        transport: {} as never,
        serviceToken: config.serviceToken,
        pingRedis: async () => 'PONG',
        allowedOrigins: [origin],
      }),
    path: '/internal/notifications',
  },
  {
    name: 'gateway',
    create: () =>
      createGatewayApp({
        config,
        redis,
        logger,
        fetchImpl: async () => Response.json({ status: 'ok' }),
      }),
  },
  {
    name: 'template',
    create: () => createServiceApp({ config, readinessCheck: async () => {}, logger }),
  },
];

describe.each(factories.filter(({ name }) => name !== 'template'))(
  '$name interactive API documentation',
  ({ create, name }) => {
    it('serves only public contracts, local Swagger assets and a separate document CSP', async () => {
      const app = create();
      await request(app).get('/docs').expect(308).expect('Location', '/docs/');
      const document = await request(app).get('/docs/openapi.json').expect(200);
      expect(document.body.openapi).toBe('3.0.3');
      const paths = Object.keys(document.body.paths);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.every((path) => path.startsWith('/api/v1/'))).toBe(true);
      expect(JSON.stringify(document.body)).not.toContain(config.jwtSecret);
      expect(JSON.stringify(document.body)).not.toContain(config.serviceToken);
      if (name !== 'gateway') expect(document.body.info.title).toContain(name);
      const html = await request(app).get('/docs/').expect(200);
      expect(html.text).toContain('swagger-ui-bundle.js');
      expect(html.headers['content-security-policy']).toContain("script-src 'self'");
      expect(html.headers['content-security-policy']).not.toContain("script-src 'unsafe-inline'");
      expect(html.headers['content-security-policy']).toContain("connect-src 'self'");
      const initializer = await request(app).get('/docs/swagger-ui-init.js').expect(200);
      expect(initializer.text).toContain('"validatorUrl": null');
      expect(initializer.text).toContain('"persistAuthorization": false');
      await request(app).get('/docs/swagger-ui-bundle.js').expect(200);
      await request(app).get('/docs/swagger-ui.css').expect(200);
      expect(document.headers['cache-control']).toBe('no-store');
    });
  },
);

describe.each(factories)('$name HTTP hardening', ({ create, path = '/test-payload' }) => {
  it('returns complete restrictive JSON CSP, HSTS and no framework header', async () => {
    const result = await request(create()).get('/health').expect(200);
    expect(result.headers['x-powered-by']).toBeUndefined();
    expect(result.headers['content-security-policy']).toContain("default-src 'none'");
    expect(result.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(result.headers['content-security-policy']).toContain("script-src 'none'");
    expect(result.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(result.headers['x-content-type-options']).toBe('nosniff');
    expect(result.headers['x-frame-options']).toBe('DENY');
    expect(result.headers['referrer-policy']).toBe('no-referrer');
    expect(result.headers['x-correlation-id']).toBeDefined();
  });
  it('allows only an exact configured origin and blocks hostile preflight/requests', async () => {
    const app = create();
    const allowed = await request(app).get('/health').set('Origin', origin).expect(200);
    expect(allowed.headers['access-control-allow-origin']).toBe(origin);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    await request(app)
      .options(path)
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'PATCH')
      .expect(204);
    for (const hostile of ['https://evil.example', 'http://localhost:5173.evil.example', 'null']) {
      const denied = await request(app).get('/health').set('Origin', hostile).expect(403);
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
      expect(denied.headers['content-security-policy']).toBeDefined();
    }
    await request(app)
      .options(path)
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST')
      .expect(403);
  });
  it('rejects a 1 MiB JSON before business dependencies and stays healthy', async () => {
    const app = create();
    const rejected = await request(app)
      .post(path)
      .set('X-Service-Token', config.serviceToken)
      .send({ content: 'x'.repeat(1024 * 1024) })
      .expect(413);
    expect(rejected.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(rejected.headers['x-correlation-id']).toBeDefined();
    await request(app).get('/health').expect(200);
  });
});

it.each(['*', 'null', 'https://example.test/path', 'https://user:secret@example.test'])(
  'fails closed on invalid configured origin %s',
  (value) => {
    expect(() => apiCors([value])).toThrow('ALLOWED_ORIGINS');
  },
);

it('ignores forged forwarded IPs at the gateway and trusts only its sanitized hop downstream', async () => {
  const router = express.Router();
  router.get('/api/v1/users/me', (req, res) => res.json({ ip: req.ip, protocol: req.protocol }));
  const upstream = createServer(createUsersApp({ config, authRouter: router, logger }));
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const calls: string[] = [];
  const gatewayRedis = {
    eval: jest.fn(async (_script: unknown, _count: unknown, key: unknown) => {
      calls.push(String(key));
      return [1, 1000];
    }),
  } as never;
  const app = createGatewayApp({
    config: { ...config, services: { users: `http://127.0.0.1:${address.port}` } },
    redis: gatewayRedis,
    logger,
  });
  const token = issueAccessToken({ id: 'client-fixture', role: 'CLIENT' }, config.jwtSecret);
  try {
    for (const fake of ['198.51.100.1', '203.0.113.99, 192.0.2.7']) {
      const response = await request(app)
        .get('/api/v1/users/me')
        .auth(token, { type: 'bearer' })
        .set('X-Forwarded-For', fake)
        .set('X-Forwarded-Proto', 'https')
        .expect(200);
      expect(response.body.ip).toMatch(/127\.0\.0\.1$/);
      expect(response.body.protocol).toBe('http');
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(calls[1]);
    expect(calls[0]).toMatch(/^rate-limit:gateway:[a-f0-9]{64}$/);
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it('bounds the signed webhook at the gateway without touching signature verification or proxy', async () => {
  const evalSpy = jest.fn(async () => [1, 1000]);
  const app = createGatewayApp({ config, redis: { eval: evalSpy } as never, logger });
  const rejected = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send('{"data":"' + 'x'.repeat(1024 * 1024) + '"}')
    .expect(413);
  expect(rejected.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  expect(evalSpy).not.toHaveBeenCalled();
});

it('does not include parser input or server internals in a production rejection', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const result = await request(createUsersApp({ config, logger }))
      .post('/fixture')
      .set('Content-Type', 'application/json')
      .send('{"password":"sensitive-value",broken')
      .expect(400);
    expect(result.body.error.stack).toBeUndefined();
    expect(JSON.stringify(result.body)).not.toContain('sensitive-value');
    expect(result.body.error.message).toBe('Invalid JSON body');
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
