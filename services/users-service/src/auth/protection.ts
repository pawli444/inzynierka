import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import type { RequestHandler, Request } from 'express';
import { createRedisRateLimiter, ServiceUnavailableError } from '@nutriplan/common';
const commonPasswords = new Set(
  readFileSync(new URL('./data/common-passwords.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((value) => value.normalize('NFKC').toLowerCase()),
);
// Explicit acceptance-case addition to the bundled SecLists snapshot.
commonPasswords.add('password123');
export function isAcceptablePassword(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    [...value].length >= 10 &&
    Buffer.byteLength(value, 'utf8') <= 72 &&
    !commonPasswords.has(value.normalize('NFKC').toLowerCase())
  );
}
export function loginKey(req: Request): string {
  return `${req.ip ?? 'unknown'}:${String(req.body?.email ?? '')
    .trim()
    .toLowerCase()}`;
}
export function createLoginProtection(redis: Redis, rateLimiterFactory = createRedisRateLimiter) {
  const prefix = 'users-login';
  return {
    registrationLimit: rateLimiterFactory({
      redis,
      max: 3,
      windowMs: 3600000,
      keyPrefix: 'users-register',
      keyGenerator: (req) => req.ip ?? req.socket.remoteAddress ?? 'unknown',
    }),
    middleware: rateLimiterFactory({
      redis,
      max: 5,
      windowMs: 900000,
      keyPrefix: prefix,
      keyGenerator: loginKey,
    }),
    async reset(req: Request) {
      try {
        await redis.del(
          `rate-limit:${prefix}:${createHash('sha256').update(loginKey(req)).digest('hex')}`,
        );
      } catch {
        throw new ServiceUnavailableError('Login protection is temporarily unavailable');
      }
    },
    resetLimit: rateLimiterFactory({
      redis,
      max: 3,
      windowMs: 3600000,
      keyPrefix: 'password-reset',
      keyGenerator: (req) =>
        String(req.body?.email ?? '')
          .trim()
          .toLowerCase(),
    }),
  };
}
export type LoginProtection = ReturnType<typeof createLoginProtection>;
export const noLimit: RequestHandler = (_req, _res, next) => next();
