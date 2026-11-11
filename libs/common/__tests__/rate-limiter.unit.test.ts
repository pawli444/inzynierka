import { jest } from '@jest/globals';
import { createRedisRateLimiter } from '../src/rate-limiter.ts';

describe('Redis rate limiter', () => {
  it('preserves limits across a Redis outage, recovery and local window expiry', async () => {
    let time = 0;
    let offline = false;
    const redis = {
      eval: async () => {
        if (offline) throw new Error('offline');
        return [1, 1000];
      },
    };
    const limiter = createRedisRateLimiter({
      redis,
      max: 2,
      windowMs: 1000,
      fallbackToMemory: true,
      now: () => time,
    });
    const response = () => ({
      set() {
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    });
    const req = { user: { id: 'one-user' } };
    const first = jest.fn();
    await limiter(req, response(), first);
    offline = true;
    const second = jest.fn();
    await limiter(req, response(), second);
    expect(first).toHaveBeenCalledWith();
    expect(second).toHaveBeenCalledWith();
    const denied = response();
    await limiter(req, denied, jest.fn());
    expect(denied.statusCode).toBe(429);
    offline = false;
    const recovered = response();
    await limiter(req, recovered, jest.fn());
    expect(recovered.statusCode).toBe(429);
    time = 1001;
    const reset = jest.fn();
    await limiter(req, response(), reset);
    expect(reset).toHaveBeenCalledWith();
  });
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
