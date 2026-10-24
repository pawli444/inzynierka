import { Pool } from 'pg';
import Redis from 'ioredis';

describe('development infrastructure services', () => {
  let pool;
  let redis;

  beforeAll(() => {
    pool = new Pool({
      connectionString:
        process.env.TEST_DATABASE_URL ??
        'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
    });
    redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380', {
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
  });

  afterAll(async () => {
    await Promise.allSettled([pool?.end(), redis?.quit()]);
  });

  it('can query PostgreSQL and ping Redis', async () => {
    const [databaseResult, redisResult] = await Promise.all([
      pool.query('SELECT 1 AS ready'),
      redis.ping(),
    ]);
    expect(databaseResult.rows[0].ready).toBe(1);
    expect(redisResult).toBe('PONG');
  });
});
