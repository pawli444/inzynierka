import { inboxMessages } from '../../../scripts/testing/mailpit.ts';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { consumerFailureSchemaSql, encryptResetToken } from '@nutriplan/common';
import { migrateNotifications } from '../src/database.ts';
import {
  enqueueDomainEvent,
  dispatchQueuedNotifications,
  notificationEventTypes,
  type EventJobConfig,
} from '../src/event-jobs.ts';
import { createMailTransport } from '../src/mail.ts';
import { processStreamEntry } from '../src/consumer.ts';
const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `email_jobs_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url });
const db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380');
const userId = randomUUID(),
  orderId = randomUUID(),
  subscriptionId = randomUUID(),
  email = `${randomUUID()}@example.com`;
const secret = 'test-notification-event-service-token';
let responseStatus = 200,
  contactCalls = 0;
let subscriptionStatus = 'ACTIVE';
const subscriptionNotice = {
  subscriptionId,
  userId,
  renewsAt: '2030-01-18T00:00:00.000Z',
  weekStart: '2030-01-21',
};
const server = createServer((req, res) => {
  if (req.headers['x-service-token'] !== secret) {
    res.writeHead(403).end();
    return;
  }
  if (req.url === `/internal/orders/${orderId}`) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: { id: orderId, userId } }));
    return;
  }
  if (req.url === `/internal/subscriptions/${subscriptionId}`) {
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data: {
          id: subscriptionId,
          userId,
          status: subscriptionStatus,
          nextRenewalAt: '2030-01-18T00:00:00.000Z',
          nextWeekStart: '2030-01-21T00:00:00.000Z',
        },
      }),
    );
    return;
  }
  if (req.url === `/internal/users/${userId}/contact`) {
    contactCalls++;
    res.writeHead(responseStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { id: userId, email, firstName: 'Jan' } }));
    return;
  }
  res.writeHead(404).end();
});
let config: EventJobConfig;
const smtp = createMailTransport({
  EMAIL_TRANSPORT: 'mailhog',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: process.env.TEST_SMTP_PORT ?? '1026',
});
const noop = createMailTransport({ EMAIL_TRANSPORT: 'noop' });
function event(type: string) {
  const producer = type.startsWith('user.')
    ? 'users-service'
    : type.startsWith('order.') || type === 'subscription.renewal.reminder'
      ? 'orders-service'
      : type.startsWith('payment.')
        ? 'payments-service'
        : type.startsWith('delivery.')
          ? 'delivery-service'
          : 'recommendations-service';
  return {
    eventId: randomUUID(),
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId: randomUUID(),
    producer,
    payload:
      type === 'subscription.renewal.reminder'
        ? subscriptionNotice
        : {
            userId,
            orderId,
            mealPlanId: randomUUID(),
            amount: 35000,
            currency: 'PLN',
            deliveryDate: '2030-01-15',
            encryptedToken: encryptResetToken('secret-reset-token', secret),
          },
  };
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await migrateNotifications(db);
  await db.query(consumerFailureSchemaSql);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config = {
    serviceToken: secret,
    frontendUrl: 'http://localhost:5173',
    usersUrl: origin,
    ordersUrl: origin,
  };
  try {
    await redis.xgroup(
      'CREATE',
      'events:user.registered',
      'notifications-email',
      '0-0',
      'MKSTREAM',
    );
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
  }
});
beforeEach(async () => {
  subscriptionStatus = 'ACTIVE';
  await db.query('TRUNCATE "Notification","ProcessedEvent","ConsumerFailure"');
});

it('uses the actual delivery date in the completion notice for a rescheduled day', async () => {
  const completion = event('delivery.completed');
  await enqueueDomainEvent(
    JSON.stringify({
      ...completion,
      payload: { ...completion.payload, scheduledDate: '2030-01-24' },
    }),
    db,
    noop,
    config,
  );
  const sent: string[] = [];
  await dispatchQueuedNotifications(
    db,
    {
      async send(message: { text: string }) {
        sent.push(message.text);
      },
    },
    secret,
    redis,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('2030-01-24');
});

it('sends one current subscription reminder and skips reminders invalidated by cancellation', async () => {
  const reminder = event('subscription.renewal.reminder');
  const raw = JSON.stringify(reminder);
  await Promise.all([
    enqueueDomainEvent(raw, db, smtp, config),
    enqueueDomainEvent(raw, db, smtp, config),
  ]);
  const sent: string[] = [];
  const transport = {
    async send(message: { text: string }) {
      sent.push(message.text);
    },
  };
  await dispatchQueuedNotifications(db, transport, secret, redis, {
    now: new Date('2030-01-16T00:01:00.000Z'),
  });
  subscriptionStatus = 'CANCELLED';
  await enqueueDomainEvent(
    JSON.stringify(event('subscription.renewal.reminder')),
    db,
    smtp,
    config,
  );
  expect(sent).toEqual([expect.stringContaining('2030-01-21')]);
  expect((await db.query('SELECT "expiresAt", status FROM "Notification"')).rows).toEqual([
    { expiresAt: new Date('2030-01-18T00:00:00.000Z'), status: 'SENT' },
  ]);
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  await redis.quit();
});

it('queues a single expiring reminder from a repeated next-day delivery event', async () => {
  const reminder = event('delivery.reminder');
  const raw = JSON.stringify(reminder);
  await Promise.all([
    enqueueDomainEvent(raw, db, smtp, config),
    enqueueDomainEvent(raw, db, smtp, config),
  ]);
  const { rows } = await db.query(
    'SELECT subject,status,"expiresAt" FROM "Notification" WHERE "sourceEventId"=$1',
    [reminder.eventId],
  );
  expect(rows).toEqual([
    {
      subject: 'NutriPlan - przypomnienie o jutrzejszej dostawie',
      status: 'QUEUED',
      expiresAt: new Date('2030-01-15T00:00:00Z'),
    },
  ]);
  const sent: string[] = [];
  const local = {
    async send(message: { text: string }) {
      sent.push(message.text);
    },
  };
  const options = { now: new Date('2030-01-14T09:00:00Z') };
  await dispatchQueuedNotifications(db, local, secret, redis, options);
  await dispatchQueuedNotifications(db, local, secret, redis, options);
  expect(sent).toEqual([expect.stringContaining('Jutro (2030-01-15)')]);
  // Remove only this job so the shared suite’s SMTP counts stay isolated.
  await db.query('DELETE FROM "Notification" WHERE "sourceEventId"=$1', [reminder.eventId]);
});

it('commits one welcome job and ledger before XACK, then sends one real Mailpit email', async () => {
  const envelope = event('user.registered'),
    raw = JSON.stringify(envelope),
    stream = 'events:user.registered';
  await redis.xadd(stream, '*', 'event', raw);
  const entries = (await redis.xreadgroup(
    'GROUP',
    'notifications-email',
    'integration-test',
    'COUNT',
    100,
    'STREAMS',
    stream,
    '>',
  )) as [string, [string, string[]][]][];
  const [id, fields] = entries[0][1].find(([, value]) => value.includes(raw))!;
  await processStreamEntry(redis, db, smtp, stream, id, fields, secret, config.frontendUrl, config);
  expect(
    (
      await db.query('SELECT "status" FROM "Notification" WHERE "sourceEventId"=$1', [
        envelope.eventId,
      ])
    ).rows,
  ).toEqual([{ status: 'QUEUED' }]);
  expect(
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(1);
  expect(
    ((await redis.xpending(stream, 'notifications-email', id, id, 1)) as unknown[]).length,
  ).toBe(0);
  const before = contactCalls;
  await processStreamEntry(redis, db, smtp, stream, id, fields, secret, config.frontendUrl, config);
  expect(contactCalls).toBe(before);
  await dispatchQueuedNotifications(db, smtp, secret, redis);
  await dispatchQueuedNotifications(db, smtp, secret, redis);
  const result = (
    await db.query('SELECT * FROM "Notification" WHERE "sourceEventId"=$1', [envelope.eventId])
  ).rows;
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ status: 'SENT', encryptedMessage: null });
  const messages = await inboxMessages();
  expect(
    messages.filter(
      (item) => item.MessageID.replace(/^<|>$/g, '') === `${envelope.eventId}@nutriplan.local`,
    ),
  ).toHaveLength(1);
});

it.each(notificationEventTypes)(
  'maps %s with contact from users-service and deduplicates concurrent deliveries',
  async (type) => {
    const envelope = event(type);
    if (type.startsWith('delivery.'))
      delete (envelope.payload as Partial<typeof envelope.payload>).userId;
    await Promise.all(
      Array.from({ length: 3 }, () =>
        enqueueDomainEvent(JSON.stringify(envelope), db, noop, config),
      ),
    );
    const rows = (
      await db.query('SELECT * FROM "Notification" WHERE "sourceEventId"=$1', [envelope.eventId])
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'QUEUED', recipient: email });
    expect(rows[0].encryptedMessage).not.toContain('secret-reset-token');
    await dispatchQueuedNotifications(db, noop, secret, redis);
  },
);

it('sends one confirmation email for a replayed full refund event', async () => {
  const envelope = event('payment.refunded');
  const raw = JSON.stringify(envelope);
  await Promise.all([
    enqueueDomainEvent(raw, db, smtp, config),
    enqueueDomainEvent(raw, db, smtp, config),
  ]);
  await dispatchQueuedNotifications(db, smtp, secret, redis);
  await dispatchQueuedNotifications(db, smtp, secret, redis);
  expect(
    (await inboxMessages()).filter(
      (item) => item.MessageID.replace(/^<|>$/g, '') === `${envelope.eventId}@nutriplan.local`,
    ),
  ).toEqual([expect.objectContaining({ Subject: 'NutriPlan - zwrot płatności' })]);
});

it('rolls back the job if the ledger cannot commit, then allows a safe retry', async () => {
  const envelope = event('user.registered');
  await db.query(
    `CREATE FUNCTION fail_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected ledger failure'; END $$`,
  );
  await db.query(
    'CREATE TRIGGER fail_ledger BEFORE INSERT ON "ProcessedEvent" FOR EACH ROW EXECUTE FUNCTION fail_ledger()',
  );
  await expect(enqueueDomainEvent(JSON.stringify(envelope), db, noop, config)).rejects.toThrow(
    'injected ledger failure',
  );
  expect(
    (await db.query('SELECT 1 FROM "Notification" WHERE "sourceEventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(0);
  await db.query('DROP TRIGGER fail_ledger ON "ProcessedEvent"');
  await enqueueDomainEvent(JSON.stringify(envelope), db, noop, config);
});

it('keeps the committed event ledger during SMTP failure and skips expired reset links', async () => {
  // Drain unrelated jobs before deliberately failing this transport.
  await dispatchQueuedNotifications(db, noop, secret, redis);
  const envelope = event('payment.failed');
  await enqueueDomainEvent(JSON.stringify(envelope), db, smtp, config);
  await dispatchQueuedNotifications(
    db,
    {
      async send() {
        throw new Error('SMTP unavailable');
      },
    },
    secret,
    redis,
  );
  expect(
    (
      await db.query(
        'SELECT "status","encryptedMessage" FROM "Notification" WHERE "sourceEventId"=$1',
        [envelope.eventId],
      )
    ).rows[0],
  ).toMatchObject({ status: 'FAILED', encryptedMessage: expect.any(String) });
  expect(
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(1);
  await enqueueDomainEvent(JSON.stringify(envelope), db, smtp, config);
  expect(
    (await db.query('SELECT 1 FROM "Notification" WHERE "sourceEventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(1);
  const expired = event('user.password.reset.requested');
  expired.occurredAt = new Date(Date.now() - 31 * 60000).toISOString();
  await enqueueDomainEvent(JSON.stringify(expired), db, smtp, config);
  let calls = 0;
  await dispatchQueuedNotifications(
    db,
    {
      async send() {
        calls++;
      },
    },
    secret,
    redis,
  );
  expect(calls).toBe(0);
  expect(
    (
      await db.query(
        'SELECT "status","failureCode","encryptedMessage" FROM "Notification" WHERE "sourceEventId"=$1',
        [expired.eventId],
      )
    ).rows[0],
  ).toEqual({ status: 'SKIPPED', failureCode: 'MESSAGE_EXPIRED', encryptedMessage: null });
});

it('retries dependency outages, skips deleted recipients and ignores unrelated types', async () => {
  const envelope = event('user.registered');
  responseStatus = 503;
  try {
    await expect(enqueueDomainEvent(JSON.stringify(envelope), db, noop, config)).rejects.toThrow(
      'dependency',
    );
  } finally {
    responseStatus = 200;
  }
  expect(
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(0);
  responseStatus = 404;
  try {
    await enqueueDomainEvent(JSON.stringify(envelope), db, noop, config);
  } finally {
    responseStatus = 200;
  }
  expect(
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(1);
  expect(
    (await db.query('SELECT 1 FROM "Notification" WHERE "sourceEventId"=$1', [envelope.eventId]))
      .rowCount,
  ).toBe(0);
  await expect(
    enqueueDomainEvent(JSON.stringify(event('menu.updated')), db, noop, config),
  ).resolves.toBeUndefined();
  await expect(
    enqueueDomainEvent(JSON.stringify(event('unknown.event')), db, noop, config),
  ).resolves.toBeUndefined();
  const forged = event('user.registered');
  forged.producer = 'payments-service';
  await expect(enqueueDomainEvent(JSON.stringify(forged), db, noop, config)).rejects.toThrow(
    'provenance',
  );
});
