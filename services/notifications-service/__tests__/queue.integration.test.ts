import { issueAccessToken } from '@nutriplan/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import request from 'supertest';
import { migrateNotifications } from '../src/database.ts';
import { enqueueDomainEvent } from '../src/event-jobs.ts';
import { dispatchQueuedNotifications } from '../src/queue.ts';
import { createNotificationsApp } from '../src/app.ts';
import { createMailTransport, type MailTransport } from '../src/mail.ts';
const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `mail_retry_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url });
const db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380');
const secret = 'test-only-email-queue-secret';
const userId = randomUUID(),
  email = `${randomUUID()}@example.com`;
const jwtSecret = 'test-only-admin-jwt-secret-at-least-32';
const adminJwt = issueAccessToken({ id: randomUUID(), role: 'ADMIN' }, jwtSecret);
const clientJwt = issueAccessToken({ id: randomUUID(), role: 'CLIENT' }, jwtSecret);
const noop = createMailTransport({ EMAIL_TRANSPORT: 'noop' });
const offline: MailTransport = {
  async send() {
    throw new Error('SMTP down');
  },
};
async function queued() {
  const eventId = randomUUID();
  await enqueueDomainEvent(
    JSON.stringify({
      eventId,
      type: 'user.registered',
      version: 1,
      producer: 'users-service',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      payload: { userId },
    }),
    db,
    noop,
    {
      serviceToken: secret,
      frontendUrl: 'http://localhost:5173',
      usersUrl: 'http://users.test',
      ordersUrl: 'http://orders.test',
      fetchImpl: async () =>
        new Response(JSON.stringify({ data: { id: userId, email, firstName: 'Jan' } })),
    },
  );
  return (await db.query('SELECT * FROM "Notification" WHERE "sourceEventId"=$1', [eventId]))
    .rows[0];
}
const pump = (transport: MailTransport, now = new Date()) =>
  dispatchQueuedNotifications(db, transport, secret, redis, { now });
const row = async (id: string) =>
  (await db.query('SELECT * FROM "Notification" WHERE "id"=$1', [id])).rows[0];
function app() {
  return createNotificationsApp({
    db,
    transport: noop,
    serviceToken: secret,
    jwtSecret,
    pingRedis: () => redis.ping(),
  });
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await migrateNotifications(db);
});
beforeEach(async () => {
  await db.query('TRUNCATE "Notification", "ProcessedEvent"');
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});

it('retries at one and five minutes, then stops at exactly three failed attempts', async () => {
  const job = await queued(),
    now = new Date();
  await pump(offline, now);
  expect(await row(job.id)).toMatchObject({
    status: 'FAILED',
    attempts: 1,
    nextAttemptAt: new Date(now.getTime() + 60000),
  });
  await pump(offline, new Date(now.getTime() + 59999));
  expect((await row(job.id)).attempts).toBe(1);
  await pump(offline, new Date(now.getTime() + 60000));
  expect(await row(job.id)).toMatchObject({
    status: 'FAILED',
    attempts: 2,
    nextAttemptAt: new Date(now.getTime() + 360000),
  });
  await pump(offline, new Date(now.getTime() + 359999));
  expect((await row(job.id)).attempts).toBe(2);
  await pump(offline, new Date(now.getTime() + 360000));
  expect(await row(job.id)).toMatchObject({
    status: 'DEAD_LETTER',
    attempts: 3,
    nextAttemptAt: null,
  });
  await pump(noop, new Date(now.getTime() + 9999999));
  expect((await row(job.id)).status).toBe('DEAD_LETTER');
});

it('recovers after a provider outage without creating another job', async () => {
  const job = await queued(),
    now = new Date();
  await pump(offline, now);
  let sent = 0;
  await pump(
    {
      async send() {
        sent++;
        return { providerId: 'smtp-recovered' };
      },
    },
    new Date(now.getTime() + 60000),
  );
  expect(sent).toBe(1);
  expect(await row(job.id)).toMatchObject({
    status: 'SENT',
    attempts: 2,
    encryptedMessage: null,
    providerId: 'smtp-recovered',
    nextAttemptAt: null,
  });
});

it('prevents concurrent workers from sending the same job and releases only its own Redis lock', async () => {
  const job = await queued();
  let sent = 0;
  let release!: () => void, started!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const transport = {
    async send() {
      sent++;
      started();
      await held;
      return { providerId: 'one-send' };
    },
  };
  const first = pump(transport);
  await entered;
  const key = `notification:send:${job.id}`;
  expect(await redis.get(key)).toEqual(expect.any(String));
  await pump(transport);
  expect(sent).toBe(1);
  await redis.set(key, 'another-owner', 'PX', 45000);
  release();
  await first;
  expect(await redis.get(key)).toBe('another-owner');
  await redis.del(key);
  expect((await row(job.id)).status).toBe('SENT');
});

it('does not send or spend attempts without Redis, then recovers', async () => {
  const job = await queued();
  let sent = 0;
  const down = new Redis('redis://127.0.0.1:1', {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: null,
  });
  down.on('error', () => {});
  try {
    await expect(
      dispatchQueuedNotifications(
        db,
        {
          async send() {
            sent++;
          },
        },
        secret,
        down,
      ),
    ).rejects.toThrow();
  } finally {
    down.disconnect();
  }
  expect(sent).toBe(0);
  expect(await row(job.id)).toMatchObject({ status: 'QUEUED', attempts: 0 });
  await pump(noop);
  expect((await row(job.id)).status).toBe('SKIPPED');
});

it('authorizes admin filters and retries atomically without exposing encrypted bodies', async () => {
  const job = await queued();
  await pump(offline);
  const api = app(),
    path = '/api/v1/admin/notifications';
  await request(api).get(path).expect(401);
  await request(api).get(path).set('X-Service-Token', secret).expect(401);
  await request(api).get(path).auth(clientJwt, { type: 'bearer' }).expect(403);
  const courierJwt = issueAccessToken({ id: randomUUID(), role: 'COURIER' }, jwtSecret);
  await request(api).get(path).auth(courierJwt, { type: 'bearer' }).expect(403);
  await request(api)
    .post(`${path}/${job.id}/retry`)
    .auth(courierJwt, { type: 'bearer' })
    .expect(403);
  expect((await row(job.id)).status).toBe('FAILED');

  const listed = await request(api)
    .get(`${path}?status=FAILED&limit=1&page=1`)
    .auth(adminJwt, { type: 'bearer' })
    .expect(200);
  expect(listed.body.meta).toEqual({ page: 1, limit: 1, total: 1 });
  expect(listed.body.data[0]).toMatchObject({ id: job.id, attempts: 1, status: 'FAILED' });
  expect(listed.body.data[0]).not.toHaveProperty('encryptedMessage');
  expect(listed.body.data[0]).not.toHaveProperty('sourceEventId');
  for (const query of ['status=UNKNOWN', 'limit=101', 'page=0', 'extra=true'])
    await request(api).get(`${path}?${query}`).auth(adminJwt, { type: 'bearer' }).expect(400);
  await request(api)
    .post(`${path}/${job.id}/retry`)
    .auth(clientJwt, { type: 'bearer' })
    .expect(403);
  const outcomes = await Promise.all(
    [1, 2].map(() =>
      request(api).post(`${path}/${job.id}/retry`).auth(adminJwt, { type: 'bearer' }),
    ),
  );
  expect(outcomes.map((x) => x.status).sort()).toEqual([202, 409]);
  expect(await row(job.id)).toMatchObject({ status: 'QUEUED', attempts: 0, nextAttemptAt: null });
  await pump(noop);
  await request(api).post(`${path}/${job.id}/retry`).auth(adminJwt, { type: 'bearer' }).expect(409);
  await request(api).post(`${path}/invalid/retry`).auth(adminJwt, { type: 'bearer' }).expect(400);
  await request(api)
    .post(`${path}/${randomUUID()}/retry`)
    .auth(adminJwt, { type: 'bearer' })
    .expect(404);
});

it('recovers stale SENDING rows but never sends an expired reset', async () => {
  const job = await queued();
  await db.query(
    'UPDATE "Notification" SET "status"=\'SENDING\',"updatedAt"=CURRENT_TIMESTAMP - INTERVAL \'2 minutes\' WHERE "id"=$1',
    [job.id],
  );
  await pump(noop);
  expect((await row(job.id)).status).toBe('SKIPPED');
  const expired = await queued();
  await db.query(
    'UPDATE "Notification" SET "status"=\'FAILED\',"expiresAt"=CURRENT_TIMESTAMP - INTERVAL \'1 minute\',"nextAttemptAt"=CURRENT_TIMESTAMP WHERE "id"=$1',
    [expired.id],
  );
  await request(app())
    .post(`/api/v1/admin/notifications/${expired.id}/retry`)
    .auth(adminJwt, { type: 'bearer' })
    .expect(409);
  let sent = 0;
  await pump({
    async send() {
      sent++;
    },
  });
  expect(sent).toBe(0);
  expect(await row(expired.id)).toMatchObject({
    status: 'SKIPPED',
    failureCode: 'MESSAGE_EXPIRED',
    encryptedMessage: null,
  });
});
