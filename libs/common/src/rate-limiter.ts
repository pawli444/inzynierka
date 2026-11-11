import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import type { RequestHandler } from 'express';
import { ServiceUnavailableError } from './errors.ts';

const incrementWindowScript = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
return { count, ttl }
`;

interface RedisRateLimiterOptions {
  redis: Redis;
  windowMs?: number;
  max?: number;
  keyPrefix?: string;
  /** Single-instance emergency limiter; successful requests are mirrored locally. */
  fallbackToMemory?: boolean;
  now?: () => number;
  keyGenerator?: (req: import('express').Request) => string | Promise<string>;
}

export function createRedisRateLimiter({
  redis,
  windowMs = 15 * 60 * 1000,
  max = 100,
  keyPrefix = 'global',
  fallbackToMemory = false,
  now = Date.now,
  keyGenerator = (req) => req.user?.id ?? req.ip ?? req.socket?.remoteAddress ?? 'unknown',
}: RedisRateLimiterOptions): RequestHandler {
  if (!redis) throw new TypeError('A Redis client is required for the rate limiter');
  const windows = new Map<string, { count: number; expiresAt: number }>();

  return async (req, res, next) => {
    try {
      const rawKey = String(await keyGenerator(req));
      const digest = createHash('sha256').update(rawKey).digest('hex');
      let local: { count: number; expiresAt: number } | undefined;
      if (fallbackToMemory) {
        const time = now();
        for (const [key, entry] of windows) if (entry.expiresAt <= time) windows.delete(key);
        local = windows.get(digest);
        if (!local) {
          if (windows.size >= 10000) throw new Error('Emergency limiter capacity reached');
          local = { count: 0, expiresAt: time + windowMs };
          windows.set(digest, local);
        }
        local.count += 1;
      }
      let count: number | string;
      let ttl: number | string;
      try {
        [count, ttl] = (await redis.eval(
          incrementWindowScript,
          1,
          `rate-limit:${keyPrefix}:${digest}`,
          String(windowMs),
        )) as [number | string, number | string];
        if (local && local.count > Number(count)) {
          count = local.count;
          ttl = Math.max(Number(ttl), local.expiresAt - now());
        }
      } catch (error) {
        if (!local) throw error;
        count = local.count;
        ttl = local.expiresAt - now();
        res.set('RateLimit-Policy', 'local-emergency');
      }
      const remaining = Math.max(0, max - Number(count));
      const resetSeconds = Math.max(1, Math.ceil(Number(ttl) / 1000));

      res.set('RateLimit-Limit', String(max));
      res.set('RateLimit-Remaining', String(remaining));
      res.set('RateLimit-Reset', String(resetSeconds));

      if (Number(count) > max) {
        res.set('Retry-After', String(resetSeconds));
        return res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests',
            correlationId: req.correlationId ?? null,
          },
        });
      }

      return next();
    } catch {
      return next(new ServiceUnavailableError('Rate limiting is temporarily unavailable'));
    }
  };
}
