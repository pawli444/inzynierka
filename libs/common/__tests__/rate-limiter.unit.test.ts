import { jest } from '@jest/globals';
import { createRedisRateLimiter } from '../src/rate-limiter.ts';

describe('Redis rate limiter', () => {
  it('sets rate headers and continues under the configured limit', async () => {
    const redis = { eval: jest.fn(async () => [2, 30000]) };
    const req = { ip: '127.0.0.1', correlationId: 'request-1' };
    const res = {
      headers: {},
      set(name, value) {
        this.headers[name] = value;
        return this;
      },
    };
    const next = jest.fn();

    await createRedisRateLimiter({ redis, max: 5 })(req, res, next);

    expect(res.headers['RateLimit-Remaining']).toBe('3');
    expect(next).toHaveBeenCalledWith();
  });

  it('returns 429 and Retry-After when the limit is exceeded', async () => {
    const redis = { eval: jest.fn(async () => [6, 1200]) };
    const req = { ip: '127.0.0.1', correlationId: 'request-1' };
    const res = {
      headers: {},
      set(name, value) {
        this.headers[name] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };

    await createRedisRateLimiter({ redis, max: 5 })(req, res, jest.fn());

    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('2');
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});
