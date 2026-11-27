import { encryptResetToken, issueAccessToken } from '@nutriplan/common';
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import request from 'supertest';
import { migrateNotifications } from '../src/database.ts';
import { enqueueDomainEvent } from '../src/event-jobs.ts';
import { dispatchQueuedNotifications } from '../src/queue.ts';
import { createNotificationsApp } from '../src/app.ts';
import { createMailTransport, type MailMessage, type MailTransport } from '../src/mail.ts';
import { createDeliveryPolicy, sendGridDailyLimit } from '../src/delivery-policy.ts';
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
const smtp = createMailTransport({
  EMAIL_TRANSPORT: 'mailhog',
  SMTP_HOST: process.env.TEST_SMTP_HOST ?? '127.0.0.1',
  SMTP_PORT: process.env.TEST_SMTP_PORT ?? '1026',
});
const offline: MailTransport = {
  async send() {
    throw new Error('SMTP down');
  },
};
async function queued(type = 'user.registered') {
  const eventId = randomUUID();
  await enqueueDomainEvent(
    JSON.stringify({
      eventId,
      type,
      version: 1,
      producer: 'users-service',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      payload: {
        userId,
        ...(type === 'user.password.reset.requested'
          ? { encryptedToken: encryptResetToken('fixture-reset-token', secret) }
          : {}),
      },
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
    fetchImpl: async () => Response.json({ data: { id: userId, email, firstName: 'Jan' } }),
  });
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await migrateNotifications(db);
});
beforeEach(async () => {
  await db.query('TRUNCATE "Notification", "ProcessedEvent", "NotificationPreference"');
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});

it('deduplicates identical mail across replicas and preserves password resets beyond the recipient rate cap', async () => {
  const logger = { warn: jest.fn() };
  const policySecret = randomUUID();
  const policy = createDeliveryPolicy(redis, { secret: policySecret, logger });
  const sent: MailMessage[] = [];
  const transport: MailTransport = {
    mode: 'mailhog',
    async send(message) {
      sent.push(message);
    },
  };
  const replica = () =>
    createNotificationsApp({
      db,
      transport,
      serviceToken: secret,
      pingRedis: () => redis.ping(),
      deliveryPolicy: createDeliveryPolicy(redis, { secret: policySecret, logger }),
    });
  const submit = (subject: string) =>
    request(replica())
      .post('/internal/notifications')
      .set('X-Service-Token', secret)
      .send({ to: email, subject, text: 'Wiadomość testowa.' })
      .expect(201);
  await submit('Test 1');
  const duplicate = (await submit('Test 1')).body.data;
  expect(await row(duplicate.id)).toMatchObject({
    status: 'SKIPPED',
    failureCode: 'DUPLICATE_MESSAGE',
    attempts: 0,
  });
  for (let i = 2; i <= 9; i++) await submit(`Test ${i}`);
  const last = await Promise.all([submit('Test 10'), submit('Test 11')]);
  expect(last.map((response) => response.body.data.status).sort()).toEqual(['SENT', 'SKIPPED']);
  const limited = last.find(({ body }) => body.data.status === 'SKIPPED')!;
  expect(await row(limited.body.data.id)).toMatchObject({
    failureCode: 'RECIPIENT_RATE_LIMIT',
    attempts: 0,
  });
  expect(sent).toHaveLength(10);
  const reset = await queued('user.password.reset.requested');
  await dispatchQueuedNotifications(db, transport, secret, redis, { deliveryPolicy: policy });
  expect(await row(reset.id)).toMatchObject({ status: 'SENT', attempts: 1 });
  expect(sent.at(-1)?.text).toContain('fixture-reset-token');
  expect(logger.warn).toHaveBeenCalledWith(
    { notificationId: limited.body.data.id, reason: 'RECIPIENT_RATE_LIMIT' },
    'Email sending skipped',
  );
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(email);
});

it('alerts once at 80 percent of the configured SendGrid daily limit with a local transport', async () => {
  expect(() => sendGridDailyLimit({}, 'sendgrid')).toThrow('SENDGRID_DAILY_LIMIT');
  expect(sendGridDailyLimit({}, 'mailhog')).toBeUndefined();
  const dailyLimit = sendGridDailyLimit({ SENDGRID_DAILY_LIMIT: '5' }, 'sendgrid');
  const logger = { warn: jest.fn() };
  const policy = createDeliveryPolicy(redis, { secret: randomUUID(), dailyLimit, logger });
  const send = jest.fn<MailTransport['send']>().mockResolvedValue({ providerId: 'local' });
  const server = createNotificationsApp({
    db,
    transport: { mode: 'sendgrid', send },
    serviceToken: secret,
    pingRedis: () => redis.ping(),
    deliveryPolicy: policy,
  });
  for (let i = 1; i <= 5; i++) {
    const response = await request(server)
      .post('/internal/notifications')
      .set('X-Service-Token', secret)
      .send({ to: email, subject: `Wiadomość ${i}`, text: 'Treść testowa' })
      .expect(201);
    expect(response.body.data.status).toBe('SENT');
    if (i === 3) expect(logger.warn).not.toHaveBeenCalled();
  }
  expect(send).toHaveBeenCalledTimes(5);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledWith(
    { day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), count: 4, dailyLimit: 5 },
    'SendGrid daily usage reached 80 percent',
  );
});

it('protects notification preferences and checks consent again before queued marketing delivery', async () => {
  const server = app();
  const path = '/api/v1/users/me/notification-preferences';
  const bearer = issueAccessToken({ id: userId, role: 'CLIENT' }, jwtSecret);
  const set = (marketingUpdates: boolean) =>
    request(server).patch(path).auth(bearer, { type: 'bearer' }).send({ marketingUpdates });
  const marketing = () =>
    request(server)
      .post('/internal/notifications/marketing')
      .set('X-Service-Token', secret)
      .send({ userId });
  await request(server).get(path).expect(401);
  await request(server)
    .patch(path)
    .auth(bearer, { type: 'bearer' })
    .send({ payment: false })
    .expect(400);
  await request(server)
    .patch(path)
    .auth(bearer, { type: 'bearer' })
    .send({ delivery: false })
    .expect(400);
  await request(server)
    .post('/internal/notifications/marketing')
    .set('X-Service-Token', secret)
    .send({ userId, to: 'other@example.test' })
    .expect(400);
  await request(server)
    .post('/internal/notifications')
    .set('X-Service-Token', secret)
    .send({ to: email, template: 'MARKETING_UPDATE', data: {} })
    .expect(400);
  expect((await marketing().expect(202)).body.data).toEqual({ status: 'SKIPPED' });
  await set(true).expect(200);
  const job = (await marketing().expect(202)).body.data;
  expect(job.status).toBe('QUEUED');
  await set(false).expect(200);
  const transaction = await queued();
  const sent: MailMessage[] = [];
  await pump({
    async send(message) {
      sent.push(message);
    },
  });
  expect((await row(job.id)).failureCode).toBe('MARKETING_DISABLED');
  expect((await row(transaction.id)).status).toBe('SENT');
  expect(sent).toHaveLength(1);
  expect(sent[0].subject).toBe('Witaj w NutriPlan');
  expect(
    (await request(server).get(path).auth(bearer, { type: 'bearer' }).expect(200)).body.data,
  ).toEqual({ marketingUpdates: false, payment: true, delivery: true });
});

it('puts the one-use unsubscribe link in the footer and consumes it without sign-in', async () => {
  const server = app();
  const path = '/api/v1/users/me/notification-preferences';
  const bearer = issueAccessToken({ id: userId, role: 'CLIENT' }, jwtSecret);
  const enable = () =>
    request(server).patch(path).auth(bearer, { type: 'bearer' }).send({ marketingUpdates: true });
  await enable().expect(200);
  await request(server)
    .post('/internal/notifications/marketing')
    .set('X-Service-Token', secret)
    .send({ userId })
    .expect(202);
  const sent: MailMessage[] = [];
  await pump({
    async send(message) {
      sent.push(message);
    },
  });
  expect(sent).toHaveLength(1);
  expect(sent[0].html).toContain('Wypisz się z wiadomości o nowościach');
  const url = new URL(sent[0].text.trim().split('\n').at(-1)!);
  expect(url.pathname).toBe('/notification-preferences/unsubscribe');
  expect(url.search).toBe('');
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const optOut = () => request(server).post('/api/v1/notifications/unsubscribe').send({ token });
  await request(server)
    .post('/api/v1/notifications/unsubscribe')
    .send({ token: 'invalid' })
    .expect(400);
  const results = await Promise.all([optOut(), optOut()]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
  await enable().expect(200);
  await optOut().expect(400);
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
  await pump(smtp);
  expect(await row(job.id)).toMatchObject({ status: 'SENT', providerId: expect.any(String) });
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
