import { resetDatabase } from '@nutriplan/testing';
import { inboxMessages, inboxRaw } from '../../../scripts/testing/mailpit.ts';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createNotificationsApp } from '../src/app.ts';
import { migrateNotifications } from '../src/database.ts';
import { createMailTransport } from '../src/mail.ts';
import type { MailTransport } from '../src/mail.ts';

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `notifications_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: url });
const db = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
const token = 'test-only-notifications-service-token';
const recipient = `${randomUUID()}@example.com`;
const message = { to: recipient, subject: 'Test NutriPlan I-075', text: 'Wiadomość testowa.' };
const smtp = createMailTransport({
  EMAIL_TRANSPORT: 'mailhog',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: process.env.TEST_SMTP_PORT ?? '1026',
});
function app(transport: MailTransport = smtp) {
  return createNotificationsApp({
    db,
    transport,
    serviceToken: token,
    pingRedis: async () => 'PONG',
  });
}
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await Promise.all([migrateNotifications(db), migrateNotifications(db)]);
});
beforeEach(async () => {
  await resetDatabase(admin, schema);
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});

it('requires the service token, validates input and does not send invalid messages', async () => {
  await request(app()).post('/internal/notifications').send(message).expect(403);
  await request(app())
    .post('/internal/notifications')
    .set('X-Service-Token', 'wrong')
    .send(message)
    .expect(403);
  for (const invalid of [
    { ...message, to: 'a@example.com,b@example.com' },
    { ...message, to: 'invalid' },
    { ...message, subject: 'Hi\r\nBcc: another@example.com' },
    { ...message, from: 'spoofed@example.com' },
    { ...message, text: '' },
  ]) {
    await request(app())
      .post('/internal/notifications')
      .set('X-Service-Token', token)
      .send(invalid)
      .expect(400);
  }
  expect((await db.query('SELECT count(*)::int AS count FROM "Notification"')).rows[0].count).toBe(
    0,
  );
  await request(app()).get('/not-a-route').expect(404);
});

it('sends to real Mailpit without a SendGrid key and saves the SMTP acknowledgement', async () => {
  const response = await request(app())
    .post('/internal/notifications')
    .set('X-Service-Token', token)
    .send(message)
    .expect(201);
  expect(response.body.data).toMatchObject({ status: 'SENT', providerId: expect.any(String) });
  const saved = (
    await db.query('SELECT * FROM "Notification" WHERE "id"=$1', [response.body.data.id])
  ).rows[0];
  expect(saved).toMatchObject({
    recipient,
    status: 'SENT',
    transport: 'mailhog',
    providerId: response.body.data.providerId,
  });
  // Bodies/reset tokens are deliberately absent from the audit record.
  expect(saved).not.toHaveProperty('text');
  const messages = await inboxMessages();
  expect(messages.some((item) => item.To.some((to) => to.Address === recipient))).toBe(true);
});

it('records a real SMTP outage as FAILED and stays available for subsequent requests', async () => {
  const offline = createMailTransport({
    EMAIL_TRANSPORT: 'mailhog',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1',
  });
  const server = app(offline);
  const response = await request(server)
    .post('/internal/notifications')
    .set('X-Service-Token', token)
    .send(message)
    .expect(502);
  expect(response.body.data).toMatchObject({ status: 'FAILED', providerId: null });
  const saved = (
    await db.query('SELECT * FROM "Notification" WHERE "id"=$1', [response.body.data.id])
  ).rows[0];
  expect(saved).toMatchObject({ status: 'FAILED', failureCode: 'TRANSPORT_FAILURE' });
  await request(server).get('/health/ready').expect(200);
  await request(app())
    .post('/internal/notifications')
    .set('X-Service-Token', token)
    .send(message)
    .expect(201);
});

it('marks noop as SKIPPED rather than claiming delivery', async () => {
  const response = await request(app(createMailTransport({ EMAIL_TRANSPORT: 'noop' })))
    .post('/internal/notifications')
    .set('X-Service-Token', token)
    .send(message)
    .expect(201);
  expect(response.body.data).toMatchObject({ status: 'SKIPPED', providerId: null });
  expect(() => createMailTransport({ EMAIL_TRANSPORT: 'sendgrid' })).toThrow('SENDGRID_API_KEY');
  expect(() => createMailTransport({ EMAIL_TRANSPORT: 'typo' })).toThrow('Invalid EMAIL_TRANSPORT');
});

it('sends a rendered template as a multipart message to Mailpit', async () => {
  const to = `${randomUUID()}@example.com`;
  await request(app())
    .post('/internal/notifications')
    .set('X-Service-Token', token)
    .send({
      to,
      template: 'WELCOME',
      data: { firstName: '<script>test</script>' },
    })
    .expect(201);
  const messages = await inboxMessages();
  const sent = messages.find((item) => item.To.some((recipient) => recipient.Address === to));
  expect(sent).toBeDefined();
  const raw = await inboxRaw(sent!.ID);
  expect(raw).toMatch(/Content-Type: multipart\/alternative/i);
  expect(raw).toMatch(/Content-Type: text\/plain/i);
  expect(raw).toMatch(/Content-Type: text\/html/i);
});
