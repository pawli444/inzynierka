import request from 'supertest';
import { jest } from '@jest/globals';
import { createGatewayApp } from '../src/app.ts';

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

describe('API gateway', () => {
  it('keeps liveness healthy while reporting unavailable upstream services', async () => {
    const app = createGatewayApp({
      config,
      redis: { eval: jest.fn(async () => [1, 10000]) },
      logger,
      fetchImpl: async () => {
        throw new Error('not running');
      },
    });

    await request(app)
      .get('/health')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('degraded');
        expect(body.services).toHaveLength(7);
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
});
