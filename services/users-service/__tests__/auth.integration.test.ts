import { resetDatabase, testDatabase } from '@nutriplan/testing';
import request from 'supertest';
import bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { randomUUID, createHash } from 'node:crypto';
import { createUsersDatabase } from '../src/database.ts';
import { createAuthRouter } from '../src/auth/routes.ts';
import { createUsersApp } from '../src/app.ts';
import { publishPendingEvents } from '../src/outbox.ts';
import type { UsersConfig } from '../src/config/env.ts';

const db = createUsersDatabase(
  process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
);
const isolation = testDatabase();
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
const email = `${randomUUID()}@example.com`;
const credentials = { email, password: 'HasloTestowe123!', firstName: 'Jan', lastName: 'Kowalski' };
let app: ReturnType<typeof createUsersApp>;
let userId: string;
let accessToken: string;
let cookies: string[];
let csrf: string;

beforeAll(async () => {
  app = createUsersApp({
    config,
    authRouter: await createAuthRouter(db, config),
    logger: { info() {}, error() {} },
  });
});
beforeEach(async () => {
  await resetDatabase(isolation);
  const registration = await request(app)
    .post('/api/v1/auth/register')
    .send(credentials)
    .expect(201);
  userId = registration.body.data.user.id;
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: credentials.password })
    .expect(200);
  accessToken = login.body.data.accessToken;
  cookies = (login.headers['set-cookie'] as unknown as string[]).map(
    (value) => value.split(';')[0],
  );
  csrf = decodeURIComponent(cookies.find((value) => value.startsWith('csrf_token='))!.slice(11));
});
afterAll(async () => {
  await db.outboxEvent.deleteMany({ where: { aggregateId: userId ?? 'missing' } });
  await db.user.deleteMany({ where: { email } });
  await db.$disconnect();
  await isolation.end();
});

it('registers a CLIENT and an outbox envelope atomically without logging in', async () => {
  const registeredEmail = `registered-${email}`;
  const registrationCredentials = { ...credentials, email: registeredEmail };
  const forgedEmail = `forged-${email}`;
  await request(app)
    .post('/api/v1/auth/register')
    .send({ ...credentials, email: forgedEmail, role: 'ADMIN' })
    .expect(400);
  expect(await db.user.findUnique({ where: { email: forgedEmail } })).toBeNull();

  const result = await request(app).post('/api/v1/auth/register').send(registrationCredentials);
  expect(result.status).toBe(201);
  expect(result.headers['set-cookie']).toBeUndefined();
  expect(Object.keys(result.body.data.user).sort()).toEqual(
    ['id', 'email', 'firstName', 'lastName', 'role', 'emailVerified'].sort(),
  );
  const registeredId = result.body.data.user.id;
  expect(result.body.data.user.role).toBe('CLIENT');
  const stored = await db.user.findUniqueOrThrow({ where: { id: registeredId } });
  expect(bcrypt.getRounds(stored.passwordHash)).toBe(12);
  expect(await bcrypt.compare(credentials.password, stored.passwordHash)).toBe(true);
  const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: registeredId } });
  expect(event.status).toBe('PENDING');
  expect(event.payload).toMatchObject({
    eventId: event.id,
    type: 'user.registered',
    payload: { userId: registeredId, email: registeredEmail },
  });
});
it('rejects a duplicate normalized email', async () => {
  const result = await request(app)
    .post('/api/v1/auth/register')
    .send({ ...credentials, email: email.toUpperCase() })
    .expect(409);
  expect(result.body.error.code).toBe('CONFLICT');
});
it('rejects short and over-72-byte passwords without leaking their values', async () => {
  for (const password of ['short', 'ą'.repeat(37)]) {
    const result = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...credentials, password });
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).not.toContain(password);
  }
});
it('returns identical errors for wrong password and missing account', async () => {
  const a = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: 'wrong-password' });
  const b = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: `missing-${email}`, password: 'wrong-password' });
  expect(a.status).toBe(401);
  expect(b.status).toBe(401);
  expect(a.body.error.message).toBe(b.body.error.message);
});
it('logs in with scoped cookies and stores only the refresh hash', async () => {
  await db.refreshToken.deleteMany({ where: { userId } });
  const result = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: credentials.password });
  expect(result.status).toBe(200);
  expect(result.body.data.expiresIn).toBe(900);
  accessToken = result.body.data.accessToken;
  const setCookies = result.headers['set-cookie'] as unknown as string[];
  expect(setCookies[0]).toContain('HttpOnly');
  expect(setCookies[0]).toContain('Path=/api/v1/auth');
  expect(setCookies[0]).toContain('SameSite=Strict');
  cookies = setCookies.map((value) => value.split(';')[0]);
  const rawToken = cookies[0].split('=')[1];
  csrf = decodeURIComponent(cookies[1].slice('csrf_token='.length));
  const session = await db.refreshToken.findFirstOrThrow({ where: { userId } });
  expect(session.tokenHash).toBe(createHash('sha256').update(rawToken).digest('hex'));
  expect(JSON.stringify(result.body)).not.toContain(rawToken);
});
it('protects /me and internal contact information', async () => {
  expect((await request(app).get('/api/v1/users/me')).status).toBe(401);
  const me = await request(app).get('/api/v1/users/me').auth(accessToken, { type: 'bearer' });
  expect(me.status).toBe(200);
  expect(me.body.data.user.email).toBe(email);
  expect((await request(app).get(`/internal/users/${userId}/contact`)).status).toBe(403);
  const contact = await request(app)
    .get(`/internal/users/${userId}/contact`)
    .set('X-Service-Token', config.serviceToken);
  expect(contact.body.data).toEqual({
    id: userId,
    email,
    firstName: 'Jan',
    role: 'CLIENT',
    isActive: true,
  });
});
it('rejects hostile origins and logout without signed session CSRF', async () => {
  expect(
    (
      await request(app)
        .post('/api/v1/auth/login')
        .set('Origin', 'https://evil.example')
        .send({ email, password: credentials.password })
    ).status,
  ).toBe(403);
  expect((await request(app).post('/api/v1/auth/logout').set('Cookie', cookies)).status).toBe(403);
  expect((await db.refreshToken.findFirstOrThrow({ where: { userId } })).revokedAt).toBeNull();
});
it('logs out, revokes the family and allows repeated logout', async () => {
  const result = await request(app)
    .post('/api/v1/auth/logout')
    .set('Cookie', cookies)
    .set('X-CSRF-Token', csrf);
  expect(result.status).toBe(204);
  expect((await db.refreshToken.findFirstOrThrow({ where: { userId } })).revokedAt).not.toBeNull();
  expect((await request(app).post('/api/v1/auth/logout')).status).toBe(204);
});
it('rolls back the account when writing its event fails', async () => {
  const rejectedEmail = `rollback-${email}`;
  await db.$executeRawUnsafe(
    `ALTER TABLE "OutboxEvent" ADD CONSTRAINT "test_reject_registration" CHECK (payload #>> '{payload,email}' <> '${rejectedEmail}') NOT VALID`,
  );
  try {
    const result = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...credentials, email: rejectedEmail });
    expect(result.status).toBe(500);
    expect(await db.user.findUnique({ where: { email: rejectedEmail } })).toBeNull();
    expect(await db.outboxEvent.count({ where: { aggregateId: userId } })).toBe(1);
  } finally {
    await db.$executeRawUnsafe(
      'ALTER TABLE "OutboxEvent" DROP CONSTRAINT "test_reject_registration"',
    );
  }
});
it('keeps events pending during a Redis outage', async () => {
  const offline = {
    xadd: async () => {
      throw new Error('offline');
    },
  } as unknown as Redis;
  await publishPendingEvents(db, offline);
  const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: userId } });
  expect(event.status).toBe('PENDING');
  expect(event.attempts).toBe(1);
  expect(event.nextAttemptAt).not.toBeNull();
  await db.outboxEvent.update({ where: { id: event.id }, data: { nextAttemptAt: null } });
});
it('publishes the pending event to Redis Streams', async () => {
  const redis = new Redis(
    process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380',
  );
  try {
    await publishPendingEvents(db, redis);
    const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: userId } });
    expect(event.status).toBe('PUBLISHED');
    const entries = await redis.xrange('events:user.registered', '-', '+');
    expect(entries.some(([, fields]) => JSON.parse(fields[1]).eventId === event.id)).toBe(true);
  } finally {
    await redis.quit();
  }
});
