import request from 'supertest';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { jest } from '@jest/globals';
import { createUsersDatabase } from '../src/database.ts';
import { createAuthRouter } from '../src/auth/routes.ts';
import { createUsersApp } from '../src/app.ts';
import { cleanupExpiredSessions, createSession, hashRefreshToken } from '../src/auth/sessions.ts';
import type { UsersConfig } from '../src/config/env.ts';
const db = createUsersDatabase(
  process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
);
const config: UsersConfig = {
  port: 3001,
  serviceName: 'users-service',
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl: '',
  redisUrl: '',
  jwtSecret: 'test-only-jwt-secret-0123456789abcdef',
  serviceToken: 'test-only-service-token-0123456789',
  allowedOrigins: ['http://localhost:5173'],
  jsonBodyLimit: '100kb',
  bcryptRounds: 12,
  refreshTokenDays: 7,
};

const userId = randomUUID();
const email = `${userId}@example.com`;
const password = 'HasloTestowe123!';
const logger = { warn: jest.fn(), error() {}, info() {} };
let app: ReturnType<typeof createUsersApp>;
beforeAll(async () => {
  await db.user.create({
    data: {
      id: userId,
      email,
      passwordHash: await bcrypt.hash(password, 12),
      firstName: 'Jan',
      lastName: 'Test',
    },
  });
  app = createUsersApp({ config, authRouter: await createAuthRouter(db, config, logger), logger });
});
beforeEach(async () => {
  await db.refreshToken.deleteMany({ where: { userId } });
  logger.warn.mockClear();
});
afterAll(async () => {
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});
function sessionCookies(response: request.Response) {
  const cookies = (response.headers['set-cookie'] as unknown as string[]).map(
    (value) => value.split(';')[0],
  );
  return {
    cookies,
    csrf: decodeURIComponent(cookies.find((value) => value.startsWith('csrf_token='))!.slice(11)),
    token: decodeURIComponent(
      cookies.find((value) => value.startsWith('refresh_token='))!.slice(14),
    ),
  };
}
async function login() {
  const response = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return sessionCookies(response);
}
const refresh = (session: ReturnType<typeof sessionCookies>) =>
  request(app)
    .post('/api/v1/auth/refresh')
    .set('Cookie', session.cookies)
    .set('X-CSRF-Token', session.csrf);
it('rotates cookies and returns only accessToken and expiresIn without a bearer token', async () => {
  const original = await login();
  const result = await refresh(original);
  expect(result.status).toBe(200);
  expect(Object.keys(result.body.data).sort()).toEqual(['accessToken', 'expiresIn']);
  expect(result.body.data.expiresIn).toBe(900);
  const successor = sessionCookies(result);
  expect(successor.token).not.toBe(original.token);
  expect(successor.csrf).not.toBe(original.csrf);
  const tokens = await db.refreshToken.findMany({ where: { userId } });
  expect(tokens).toHaveLength(2);
  expect(new Set(tokens.map((token) => token.familyId)).size).toBe(1);
  expect(tokens.filter((token) => !token.revokedAt)).toHaveLength(1);
  expect(tokens.some((token) => token.tokenHash === hashRefreshToken(successor.token))).toBe(true);
  await request(app)
    .get('/api/v1/users/me')
    .auth(result.body.data.accessToken, { type: 'bearer' })
    .expect(200);
});
it('commits family revocation before returning 401 on reuse, without revoking other sessions', async () => {
  const original = await login();
  const other = await login();
  const successor = sessionCookies(await refresh(original));
  expect((await refresh(original)).status).toBe(401);
  const originalDb = await db.refreshToken.findUniqueOrThrow({
    where: { tokenHash: hashRefreshToken(original.token) },
  });
  expect(
    await db.refreshToken.count({ where: { familyId: originalDb.familyId, revokedAt: null } }),
  ).toBe(0);
  expect((await refresh(successor)).status).toBe(401);
  expect((await refresh(other)).status).toBe(200);
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ userId, familyId: originalDb.familyId }),
    'Refresh token reuse detected',
  );
});
it('serializes concurrent refreshes and revokes the one successor after reuse', async () => {
  const original = await login();
  const results = await Promise.all([refresh(original), refresh(original)]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 401]);
  const tokens = await db.refreshToken.findMany({ where: { userId } });
  expect(tokens).toHaveLength(2);
  expect(tokens.every((token) => token.revokedAt)).toBe(true);
});
it('rejects missing, unknown and expired refresh tokens', async () => {
  await request(app).post('/api/v1/auth/refresh').expect(401);
  await request(app)
    .post('/api/v1/auth/refresh')
    .set('Cookie', 'refresh_token=unknown')
    .expect(401);
  const original = await login();
  await db.refreshToken.updateMany({
    where: { userId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  expect((await refresh(original)).status).toBe(401);
  expect(await db.refreshToken.count({ where: { userId } })).toBe(1);
});
it('rejects missing CSRF and hostile origins without consuming the session', async () => {
  const original = await login();
  await request(app).post('/api/v1/auth/refresh').set('Cookie', original.cookies).expect(403);
  await refresh(original).set('Origin', 'https://evil.example').expect(403);
  expect((await refresh(original)).status).toBe(200);
  // Invalid CSRF on an already consumed token must not revoke the successor.
  await request(app)
    .post('/api/v1/auth/refresh')
    .set('Cookie', original.cookies)
    .set('X-CSRF-Token', 'forged')
    .expect(403);
  expect(await db.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(1);
});
it('caps concurrent logins at five families', async () => {
  await Promise.all(Array.from({ length: 7 }, () => createSession(db, userId, 7, {})));
  const active = await db.refreshToken.findMany({ where: { userId, revokedAt: null } });
  expect(new Set(active.map((session) => session.familyId)).size).toBe(5);
});
it('evicts the oldest session even when it has recently rotated', async () => {
  const oldest = await login();
  const initial = await db.refreshToken.findUniqueOrThrow({
    where: { tokenHash: hashRefreshToken(oldest.token) },
  });
  await db.refreshToken.update({
    where: { id: initial.id },
    data: { createdAt: new Date(Date.now() - 60000) },
  });
  await refresh(oldest).expect(200);
  for (let i = 0; i < 5; i++) await createSession(db, userId, 7, {});
  expect(
    await db.refreshToken.count({ where: { familyId: initial.familyId, revokedAt: null } }),
  ).toBe(0);
});
it('retains expired ancestors while a successor exists, then cleans an expired family', async () => {
  const original = await login();
  await refresh(original).expect(200);
  await db.refreshToken.update({
    where: { tokenHash: hashRefreshToken(original.token) },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  await cleanupExpiredSessions(db);
  expect(await db.refreshToken.count({ where: { userId } })).toBe(2);
  await db.refreshToken.updateMany({
    where: { userId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  await cleanupExpiredSessions(db);
  expect(await db.refreshToken.count({ where: { userId } })).toBe(0);
});
it('logout of a consumed token also revokes its current successor', async () => {
  const original = await login();
  const successor = sessionCookies(await refresh(original));
  await request(app)
    .post('/api/v1/auth/logout')
    .set('Cookie', original.cookies)
    .set('X-CSRF-Token', original.csrf)
    .expect(204);
  expect((await refresh(successor)).status).toBe(401);
});

it('sets production cookie attributes and clears the same host-only paths on logout', async () => {
  const production = { ...config, nodeEnv: 'production' };
  const secured = createUsersApp({
    config: production,
    authRouter: await createAuthRouter(db, production, logger),
    logger,
  });
  const response = await request(secured)
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);
  const set = response.headers['set-cookie'] as unknown as string[];
  const refreshCookie = set.find((value) => value.startsWith('refresh_token='))!;
  const csrfCookie = set.find((value) => value.startsWith('csrf_token='))!;
  for (const cookie of [refreshCookie, csrfCookie]) {
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).not.toContain('Domain=');
  }
  expect(refreshCookie).toContain('HttpOnly');
  expect(refreshCookie).toContain('Path=/api/v1/auth');
  expect(csrfCookie).not.toContain('HttpOnly');
  expect(csrfCookie).toMatch(/Path=\/(?:;|$)/);
  const session = sessionCookies(response);
  const logout = await request(secured)
    .post('/api/v1/auth/logout')
    .set('Cookie', session.cookies)
    .set('X-CSRF-Token', session.csrf)
    .expect(204);
  const cleared = logout.headers['set-cookie'] as unknown as string[];
  expect(cleared.find((value) => value.startsWith('refresh_token='))).toContain(
    'Path=/api/v1/auth',
  );
  expect(cleared.find((value) => value.startsWith('csrf_token='))).toMatch(/Path=\/(?:;|$)/);
  expect(
    cleared.every(
      (value) =>
        value.includes('Secure') &&
        value.includes('SameSite=Strict') &&
        value.includes('Expires=Thu, 01 Jan 1970'),
    ),
  ).toBe(true);
});
