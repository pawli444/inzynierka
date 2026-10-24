import request from 'supertest';
import { createServiceApp } from '../src/app.ts';

const config = { allowedOrigins: ['http://localhost:5173'], jsonBodyLimit: '100kb' };
const logger = { error() {}, info() {} };

describe('service health endpoints', () => {
  it('reports liveness without checking external dependencies', async () => {
    const app = createServiceApp({
      config,
      logger,
      readinessCheck: async () => {
        throw new Error('database offline');
      },
    });

    await request(app).get('/health').expect(200, { status: 'ok' });
  });

  it('reports readiness only when dependencies respond', async () => {
    const app = createServiceApp({ config, logger, readinessCheck: async () => {} });
    await request(app).get('/health/ready').expect(200, { status: 'ready' });
  });
});
