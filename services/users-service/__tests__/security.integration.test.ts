import { inboxMessages, inboxMessage } from '../../../scripts/testing/mailpit.ts';
import request from 'supertest';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { jest } from '@jest/globals';
import { decryptResetToken } from '@nutriplan/common';
import { createUsersDatabase } from '../src/database.ts';
import { createAuthRouter } from '../src/auth/routes.ts';
import { createPasswordRouter } from '../src/auth/passwords.ts';
import { createLoginProtection } from '../src/auth/protection.ts';
import { createUsersApp } from '../src/app.ts';
import {
  enqueueDomainEvent,
  dispatchQueuedNotifications,
} from '../../notifications-service/src/event-jobs.ts';
import { createMailTransport } from '../../notifications-service/src/mail.ts';
import { migrateNotifications } from '../../notifications-service/src/database.ts';
import type { UsersConfig } from '../src/config/env.ts';
import type { Prisma } from '../src/generated/prisma/client.ts';
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const db = createUsersDatabase(databaseUrl),
  mailDb = new Pool({ connectionString: databaseUrl });
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380');
const config: UsersConfig = {
  port: 3001,
  serviceName: 'users-service',
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl,
  redisUrl: '',
  jwtSecret: 'test-only-jwt-secret-0123456789abcdef',
  serviceToken: 'test-only-service-token-0123456789',
  allowedOrigins: ['http://localhost:5173'],
  jsonBodyLimit: '100kb',
  bcryptRounds: 12,
  refreshTokenDays: 7,
};
const userId = randomUUID(),
  email = `${userId}@example.com`,
  password = 'HasloTestowe123!';
const logger = { warn: jest.fn(), error() {}, info() {} };
let app: ReturnType<typeof createUsersApp>;
const eventIds: string[] = [];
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
  const protection = createLoginProtection(redis),
    router = Router();
  router.use(await createAuthRouter(db, config, logger, protection));
  router.use(createPasswordRouter(db, config, protection));
  app = createUsersApp({ config, authRouter: router, logger });
  await migrateNotifications(mailDb);
});
beforeEach(async () => {
  await db.user.update({
    where: { id: userId },
    data: {
      passwordHash: await bcrypt.hash(password, 12),
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  });
  // Delete only keys for the unique test email, never flush Redis.
  // Each case uses a unique email suffix or distinct IP; clear tracked login keys using the digest.
  const { createHash } = await import('node:crypto');
  for (let i = 1; i <= 12; i++)
    await redis.del(
      `rate-limit:users-login:${createHash('sha256').update(`10.10.0.${i}:${email}`).digest('hex')}`,
    );
  await redis.del(`rate-limit:password-reset:${createHash('sha256').update(email).digest('hex')}`);
});
afterAll(async () => {
  await mailDb.query('DELETE FROM "Notification" WHERE "recipient"=$1', [email]);
  await mailDb.query('DELETE FROM "ProcessedEvent" WHERE "eventId" = ANY($1::text[])', [eventIds]);
  await db.outboxEvent.deleteMany({ where: { aggregateId: userId } });
  await db.user.deleteMany({ where: { id: userId } });
  await Promise.all([db.$disconnect(), mailDb.end(), redis.quit()]);
});
const login = (attemptPassword = password, ip = '10.10.0.1') =>
  request(app)
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ email, password: attemptPassword });
const resetRequest = () => request(app).post('/api/v1/auth/password-reset/request').send({ email });
async function latestReset() {
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: userId, type: 'user.password.reset.requested' },
    orderBy: { sequence: 'desc' },
  });
  const envelope = event.payload as Prisma.JsonObject,
    payload = envelope.payload as Prisma.JsonObject;
  return { event, token: decryptResetToken(payload.encryptedToken as string, config.serviceToken) };
}
it('rejects common passwords and fails closed when login or registration protection loses Redis', async () => {
  await request(app)
    .post('/api/v1/auth/register')
    .send({ email: `weak-${email}`, password: 'Password123', firstName: 'Jan', lastName: 'Test' })
    .expect(400);
  const offline = {
    eval: async () => {
      throw new Error('offline');
    },
  } as unknown as Redis;
  const router = await createAuthRouter(db, config, logger, createLoginProtection(offline));
  const offlineApp = createUsersApp({ config, authRouter: router, logger });
  await request(offlineApp).post('/api/v1/auth/login').send({ email, password }).expect(503);
  const registrationEmail = `offline-${email}`;
  await request(offlineApp)
    .post('/api/v1/auth/register')
    .send({ email: registrationEmail, password, firstName: 'Jan', lastName: 'Test' })
    .expect(503);
  expect(await db.user.findUnique({ where: { email: registrationEmail } })).toBeNull();
});
it('limits the sixth login attempt and supplies Retry-After; success resets the window', async () => {
  for (let i = 0; i < 5; i++) await login('WrongPassword!').expect(401);
  const blocked = await login();
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  await login(password, '10.10.0.2').expect(200);
  for (let i = 0; i < 6; i++) await login(password, '10.10.0.2').expect(200);
  expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).failedLoginAttempts).toBe(0);
});
it('locks the account after ten failures across IPs and writes one notification', async () => {
  for (let i = 1; i <= 10; i++) await login('WrongPassword!', `10.10.0.${i}`).expect(401);
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * 60000);
  await login(password, '10.10.0.11').expect(401);
  expect(
    await db.outboxEvent.count({ where: { aggregateId: userId, type: 'user.account.locked' } }),
  ).toBe(1);
  expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ userId }), 'Login failed');
  await db.user.update({
    where: { id: userId },
    data: { lockedUntil: new Date(Date.now() - 1000) },
  });
  await login(password, '10.10.0.12').expect(200);
});
it('rejects login for a deactivated account', async () => {
  await db.user.update({ where: { id: userId }, data: { isActive: false } });
  try {
    await login().expect(401);
  } finally {
    await db.user.update({ where: { id: userId }, data: { isActive: true } });
  }
});
it('returns the same reset response for missing accounts and limits email to three per hour', async () => {
  const existing = await resetRequest();
  const missing = await request(app)
    .post('/api/v1/auth/password-reset/request')
    .send({ email: `missing-${email}` });
  expect(existing.status).toBe(202);
  expect(missing.status).toBe(202);
  expect(existing.body).toEqual(missing.body);
  await resetRequest().expect(202);
  await resetRequest().expect(202);
  await resetRequest().expect(429);
});
it('sends encrypted reset events to real Mailpit, deduplicates, and consumes the reset once', async () => {
  await login().expect(200);
  await resetRequest().expect(202);
  const { event, token } = await latestReset();
  eventIds.push(event.id);
  expect(JSON.stringify(event.payload)).not.toContain(token);
  const record = await db.passwordResetToken.findUniqueOrThrow({
    where: { tokenHash: (await import('../src/auth/sessions.ts')).hashRefreshToken(token) },
  });
  expect(record.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60000);
  const transport = createMailTransport({
    EMAIL_TRANSPORT: 'mailhog',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: process.env.TEST_SMTP_PORT ?? '1026',
    EMAIL_FROM: 'noreply@nutriplan.local',
  });
  const jobConfig = {
    serviceToken: config.serviceToken,
    frontendUrl: 'http://localhost:5173',
    usersUrl: 'http://users.test',
    ordersUrl: 'http://orders.test',
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: { id: userId, email, firstName: 'Jan' } })),
  };
  await enqueueDomainEvent(JSON.stringify(event.payload), mailDb, transport, jobConfig);
  expect(
    (await mailDb.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.id])).rowCount,
  ).toBe(1);
  await enqueueDomainEvent(JSON.stringify(event.payload), mailDb, transport, jobConfig);
  expect(
    (await mailDb.query('SELECT 1 FROM "Notification" WHERE "sourceEventId"=$1', [event.id]))
      .rowCount,
  ).toBe(1);
  await dispatchQueuedNotifications(mailDb, transport, config.serviceToken, redis);
  const duplicate = { send: jest.fn(async () => {}) };
  await dispatchQueuedNotifications(mailDb, duplicate, config.serviceToken, redis);
  expect(duplicate.send).not.toHaveBeenCalled();
  const messages = await inboxMessages();
  const recipientMessages = messages.filter((message) =>
    message.To.some((recipient) => recipient.Address === email),
  );
  const bodies = await Promise.all(recipientMessages.map((message) => inboxMessage(message.ID)));
  expect(bodies.some((message) => message.Text.includes(token))).toBe(true);
  const newPassword = 'NoweBezpieczneHaslo456!';
  const results = await Promise.all([
    request(app).post('/api/v1/auth/password-reset/confirm').send({ token, password: newPassword }),
    request(app).post('/api/v1/auth/password-reset/confirm').send({ token, password: newPassword }),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([204, 400]);
  expect(await db.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(0);
  await login(password).expect(401);
  await login(newPassword).expect(200);
});
it('rejects expired reset tokens and atomically invalidates sessions after password change', async () => {
  await resetRequest().expect(202);
  const { token } = await latestReset();
  await db.passwordResetToken.updateMany({
    where: { userId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  await request(app)
    .post('/api/v1/auth/password-reset/confirm')
    .send({ token, password: 'NoweBezpieczneHaslo456!' })
    .expect(400);
  const session = await login();
  await request(app)
    .patch('/api/v1/users/me/password')
    .auth(session.body.data.accessToken, { type: 'bearer' })
    .send({ oldPassword: password, password: 'NoweBezpieczneHaslo456!' })
    .expect(204);
  expect(await db.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(0);
  await login(password).expect(401);
  await login('NoweBezpieczneHaslo456!').expect(200);
});

it('rejects an unauthenticated password change before touching the stored hash', async () => {
  const before = await db.user.findUniqueOrThrow({ where: { id: userId } });
  await request(app)
    .patch('/api/v1/users/me/password')
    .send({ oldPassword: password, password: 'DifferentFixture123!' })
    .expect(401);
  const after = await db.user.findUniqueOrThrow({ where: { id: userId } });
  expect(after.passwordHash).toBe(before.passwordHash);
});
