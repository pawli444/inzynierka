import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import Stripe from 'stripe';
import { Redis } from 'ioredis';
import { jest } from '@jest/globals';
import { paymentsDatabaseUrl } from '../../../scripts/payments-database.ts';
import { createOrdersDatabase } from '../../orders-service/src/database.ts';
import { createOrdersApp } from '../../orders-service/src/app.ts';
import { createPaymentsDatabase } from '../src/database.ts';
import { createPaymentsApp } from '../src/app.ts';
import { STRIPE_API_VERSION } from '../src/stripe.ts';

const prefix = `payments_test_${randomUUID().replaceAll('-', '')}`;
const schemas = { payments: `${prefix}_payments`, orders: `${prefix}_orders` };
const base = new URL(paymentsDatabaseUrl(process.env, true));
base.searchParams.delete('schema');
const admin = new pg.Pool({ connectionString: base.toString() });
const schemaUrl = (schema: string) => {
  const url = new URL(base);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const db = createPaymentsDatabase(schemaUrl(schemas.payments));
const orders = createOrdersDatabase(schemaUrl(schemas.orders));
const redisUrl = new URL('redis://127.0.0.1/5');
redisUrl.port = process.env.TEST_REDIS_PORT ?? '6380';
redisUrl.password = process.env.TEST_REDIS_PASSWORD ?? 'test-only-password';
const redis = new Redis(redisUrl.toString(), { enableOfflineQueue: false });
const logs = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
let time = new Date();
let ordersServer: Server;
let stripeServer: Server;
const config = {
  webhookSecret: 'whsec_integration_fixture',
  port: 3005,
  databaseUrl: 'unused',
  redisUrl: redisUrl.toString(),
  jwtSecret: 'payment-jwt-test-'.repeat(3),
  serviceToken: 'payment-service-test-'.repeat(3),
  stripeSecretKey: 'sk_test_fixture',
  successUrl: 'http://localhost:5173/orders/success',
  cancelUrl: 'http://localhost:5173/orders/cancel',
  allowedOrigins: [],
  ordersUrl: '',
};
type FakeSession = Record<string, unknown> & { id: string };
const sessions = new Map<string, FakeSession>();
const intents = new Map<string, { body: string; session: FakeSession }>();
const calls: { method: string; path: string; key?: string; body: string; version?: string }[] = [];
let providerFailure = false;
let badAmount = false;
let onCreate: (() => Promise<void>) | undefined;
let stripe: Stripe['checkout']['sessions'];
const makeApp = (overrides: Partial<typeof config> = {}, fetchImpl?: typeof fetch) =>
  createPaymentsApp({
    db,
    redis,
    config: { ...config, ...overrides },
    stripe,
    now: () => new Date(time),
    fetchImpl,
    logger: logs,
  });
const token = (id: string, role = 'CLIENT') =>
  jwt.sign({ role }, config.jwtSecret, { subject: id });
const pay = (app: ReturnType<typeof makeApp>, order: { id: string; userId: string }) =>
  request(app)
    .post('/api/v1/payments/checkout')
    .auth(token(order.userId), { type: 'bearer' })
    .send({ orderId: order.id });
const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server port');
  return address.port;
};
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

beforeAll(async () => {
  const connection = await admin.connect();
  try {
    for (const [name, schema] of Object.entries(schemas)) {
      await connection.query(`CREATE SCHEMA "${schema}"`);
      await connection.query(`SET search_path TO "${schema}"`);
      const migrations =
        name === 'payments'
          ? ['202611110001_payments', '202611110002_webhook_sequence']
          : ['202611110001_orders', '202611110002_order_states'];
      for (const migration of migrations)
        await connection.query(
          await readFile(
            new URL(
              `../../${name === 'payments' ? 'payments' : 'orders'}-service/prisma/migrations/${migration}/migration.sql`,
              import.meta.url,
            ),
            'utf8',
          ),
        );
    }
  } finally {
    connection.release();
  }
  const ordersApp = createOrdersApp({
    db: orders,
    config: {
      ...config,
      port: 3003,
      usersUrl: 'http://unused.test',
      recommendationsUrl: 'http://unused.test',
    },
  });
  ordersServer = createServer(ordersApp);
  config.ordersUrl = `http://127.0.0.1:${await listen(ordersServer)}`;
  stripeServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const key =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined;
    calls.push({
      method: req.method!,
      path: req.url!,
      key,
      body: raw,
      version: req.headers['stripe-version'] as string | undefined,
    });
    res.setHeader('Content-Type', 'application/json');
    if (providerFailure) {
      res.writeHead(503);
      res.end(
        JSON.stringify({ error: { type: 'api_error', message: 'private provider details' } }),
      );
      return;
    }
    if (req.method === 'GET') {
      const session = sessions.get(req.url!.split('/').at(-1)!);
      res.writeHead(session ? 200 : 404);
      res.end(JSON.stringify(session ?? { error: { message: 'missing' } }));
      return;
    }
    const previous = intents.get(key!);
    if (previous) {
      // Stripe accepts equivalent form fields irrespective of object/JSONB key order.
      const canonical = (body: string) =>
        [...new URLSearchParams(body)].sort(([a], [b]) => a.localeCompare(b));
      if (JSON.stringify(canonical(previous.body)) !== JSON.stringify(canonical(raw))) {
        res.writeHead(400);
        res.end(
          JSON.stringify({ error: { type: 'idempotency_error', message: 'Parameters changed' } }),
        );
        return;
      }
      res.end(JSON.stringify(previous.session));
      return;
    }
    const params = new URLSearchParams(raw);
    let amount = 0;
    for (let i = 0; params.has(`line_items[${i}][quantity]`); i++)
      amount +=
        Number(params.get(`line_items[${i}][quantity]`)) *
        Number(params.get(`line_items[${i}][price_data][unit_amount]`));
    const session = {
      id: `cs_test_${randomUUID().replaceAll('-', '')}`,
      object: 'checkout.session',
      client_reference_id: params.get('client_reference_id'),
      livemode: false,
      mode: 'payment',
      metadata: Object.fromEntries(
        ['userId', 'orderId', 'paymentId'].map((key) => [key, params.get(`metadata[${key}]`)]),
      ),
      amount_total: amount + (badAmount ? 1 : 0),
      currency: 'pln',
      expires_at: Number(params.get('expires_at')),
      status: 'open',
      payment_status: 'unpaid',
      payment_intent: null,
      url: 'https://checkout.stripe.com/c/pay/test-fixture',
    };
    sessions.set(session.id, session);
    intents.set(key!, { body: raw, session });
    if (onCreate) await onCreate();
    res.end(JSON.stringify(session));
  });
  const port = await listen(stripeServer);
  stripe = new Stripe('sk_test_fixture', {
    host: '127.0.0.1',
    port,
    protocol: 'http',
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    telemetry: false,
  }).checkout.sessions;
  await redis.ping();
});

beforeEach(() => {
  time = new Date();
  calls.length = 0;
  providerFailure = false;
  badAmount = false;
  onCreate = undefined;
  for (const method of Object.values(logs)) method.mockClear();
});
afterAll(async () => {
  if (ordersServer) await close(ordersServer);
  if (stripeServer) await close(stripeServer);
  await Promise.all([db.$disconnect(), orders.$disconnect(), redis.quit()]);
  for (const schema of Object.values(schemas)) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});

async function fixture() {
  const id = randomUUID();
  const start = new Date(new Date(time.getTime() + 5 * 86400000).toISOString().slice(0, 10));
  return orders.order.create({
    data: {
      id,
      userId: randomUUID(),
      mealPlanId: randomUUID(),
      orderNumber: `TEST-${id}`,
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      subtotalPln: 35000,
      totalPln: 35000,
      startDate: start,
      endDate: new Date(start.getTime() + 6 * 86400000),
      addressSnapshot: { street: 'Not sent to Stripe', city: 'Warszawa' },
      offerSnapshot: {},
      checkoutStartedAt: time,
      items: {
        create: Array.from({ length: 7 }, (_, day) =>
          ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'].map((slot) => ({
            deliveryDate: new Date(start.getTime() + day * 86400000),
            slot,
            mealId: randomUUID(),
            mealName: `Posiłek ${slot}`,
            quantity: 1,
            unitPricePln: 1000,
          })),
        ).flat(),
      },
      history: { create: { to: 'PENDING_PAYMENT', reason: 'fixture' } },
    },
  });
}

it('creates a card-only PLN session from the frozen order after durably recording the intent', async () => {
  const order = await fixture();
  onCreate = async () => {
    const pending = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(pending.stripeSessionId).toBeNull();
    expect(pending.status).toBe('CREATED');
    expect(pending.stripeCreateKey).toBe(order.id);
  };
  const response = await pay(makeApp(), order).expect(201);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body.data).toMatchObject({
    orderId: order.id,
    amountPln: 35000,
    currency: 'PLN',
  });
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment.stripeSessionId).toBe(response.body.data.sessionId);
  expect(payment.creationRetryUntil.getTime() - payment.creationStartedAt.getTime()).toBe(
    25 * 60000,
  );
  expect(payment.sessionExpiresAt.getTime() - Math.floor(time.getTime() / 1000) * 1000).toBe(
    3600000,
  );
  const call = calls[0];
  const params = new URLSearchParams(call.body);
  expect(call.key).toBe(order.id);
  expect(call.version).toBe(STRIPE_API_VERSION);
  expect(params.get('allowed_payment_method_types[0]')).toBe('card');
  expect(params.get('metadata[userId]')).toBe(order.userId);
  expect(params.get('client_reference_id')).toBe(order.id);
  expect(params.get('line_items[34][price_data][unit_amount]')).toBe('1000');
  expect(params.has('line_items[35][quantity]')).toBe(false);
  expect(params.get('success_url')).toContain('{CHECKOUT_SESSION_ID}');
  expect(new URL(params.get('cancel_url')!).searchParams.get('orderId')).toBe(order.id);
  expect(call.body).not.toContain('Not+sent+to+Stripe');
  expect(await orders.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
    status: 'PENDING_PAYMENT',
  });
});

it('reuses the same open session on double click, across application restarts and after cancel return', async () => {
  const order = await fixture();
  const first = await pay(makeApp(), order).expect(201);
  await request(makeApp()).get(`/orders/cancel?orderId=${order.id}`).expect(404);
  const next = await pay(
    makeApp({
      successUrl: 'https://changed.test/success',
      cancelUrl: 'https://changed.test/cancel',
    }),
    order,
  ).expect(200);
  expect(next.body.data).toEqual(first.body.data);
  expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
  expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
  expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
});

it('keeps one immutable intent and one provider session during concurrent requests', async () => {
  const order = await fixture();
  const app = makeApp();
  const results = await Promise.all([pay(app, order), pay(app, order), pay(app, order)]);
  expect(results.every((result) => [200, 201].includes(result.status))).toBe(true);
  expect(new Set(results.map((result) => result.body.data.sessionId)).size).toBe(1);
  expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
  expect(calls.every((call) => call.method !== 'POST' || call.key === order.id)).toBe(true);
});

it('recovers a Stripe success followed by a failed local ID save using the identical persisted parameters', async () => {
  const order = await fixture();
  await db.$executeRawUnsafe(
    `CREATE FUNCTION "${schemas.payments}".reject_session_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated database write failure'; END $$`,
  );
  await db.$executeRawUnsafe(
    `CREATE TRIGGER reject_session_save BEFORE UPDATE OF "stripeSessionId" ON "Payment" FOR EACH ROW EXECUTE FUNCTION "${schemas.payments}".reject_session_save()`,
  );
  try {
    await pay(makeApp(), order).expect(500);
    expect(
      (await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).stripeSessionId,
    ).toBeNull();
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER reject_session_save ON "Payment"');
    await db.$executeRawUnsafe(`DROP FUNCTION "${schemas.payments}".reject_session_save()`);
  }
  time = new Date(time.getTime() + 10 * 60000);
  const recovered = await pay(
    makeApp({ successUrl: 'https://changed.test/success' }),
    order,
  ).expect(200);
  expect(recovered.body.data.sessionId).toBe(intents.get(order.id)!.session.id);
  const fields = calls
    .filter((call) => call.method === 'POST')
    .map((call) => Object.fromEntries(new URLSearchParams(call.body)));
  expect(fields).toHaveLength(2);
  expect(fields[1]).toEqual(fields[0]);
  expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
});

it('stops creating after the exact 25 minute recovery window and marks missing IDs for review', async () => {
  const order = await fixture();
  providerFailure = true;
  await pay(makeApp(), order).expect(503);
  const before = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  time = new Date(before.creationRetryUntil);
  providerFailure = false;
  const response = await pay(makeApp(), order).expect(409);
  expect(response.body.error.code).toBe('PAYMENT_REQUIRES_REVIEW');
  const after = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(after).toMatchObject({
    requiresReview: true,
    stripeCreateKey: before.stripeCreateKey,
    sessionCreateHash: before.sessionCreateHash,
  });
  expect(calls).toHaveLength(1);
  await pay(makeApp(), order).expect(409);
  expect(calls).toHaveLength(1);
});

it('leaves a provider failure retryable without cancelling the order or exposing SDK details', async () => {
  const order = await fixture();
  providerFailure = true;
  const failed = await pay(makeApp(), order).expect(503);
  expect(JSON.stringify(failed.body)).not.toContain('private provider details');
  expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
  providerFailure = false;
  await pay(makeApp(), order).expect(200);
  expect(await orders.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
});

it('rejects client-supplied amount, currency, owner and callback fields before touching Stripe', async () => {
  const order = await fixture();
  for (const extra of [
    { amountPln: 1 },
    { amount: 1 },
    { currency: 'USD' },
    { userId: randomUUID() },
    { success_url: 'https://evil.test' },
  ])
    await request(makeApp())
      .post('/api/v1/payments/checkout')
      .auth(token(order.userId), { type: 'bearer' })
      .send({ orderId: order.id, ...extra })
      .expect(400);
  expect(calls).toHaveLength(0);
  expect(await db.payment.count({ where: { orderId: order.id } })).toBe(0);
});

it('requires access JWT and verifies ownership even for ADMIN', async () => {
  const order = await fixture();
  await request(makeApp())
    .post('/api/v1/payments/checkout')
    .send({ orderId: order.id })
    .expect(401);
  for (const role of ['CLIENT', 'ADMIN'])
    await request(makeApp())
      .post('/api/v1/payments/checkout')
      .auth(token(randomUUID(), role), { type: 'bearer' })
      .send({ orderId: order.id })
      .expect(403);
  expect(calls).toHaveLength(0);
});

it('rejects paid/cancelled orders and rechecks authoritative state before reopening a session', async () => {
  const order = await fixture();
  await pay(makeApp(), order).expect(201);
  await orders.order.update({ where: { id: order.id }, data: { status: 'PAID' } });
  await pay(makeApp(), order).expect(409);
  await orders.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
  await pay(makeApp(), order).expect(409);
  expect(calls).toHaveLength(1);
});

it('rechecks delivery lead time immediately before creation, accepting exactly 48 hours', async () => {
  const order = await fixture();
  time = new Date(order.startDate.getTime() - 48 * 3600000 + 1);
  await pay(makeApp(), order).expect(400);
  expect(await db.payment.count({ where: { orderId: order.id } })).toBe(0);
  time = new Date(order.startDate.getTime() - 48 * 3600000);
  await pay(makeApp(), order).expect(201);
});

it('rechecks the 48 hour boundary after an intent was saved but creation failed', async () => {
  const order = await fixture();
  time = new Date(order.startDate.getTime() - 48 * 3600000 - 60000);
  providerFailure = true;
  await pay(makeApp(), order).expect(503);
  time = new Date(time.getTime() + 120000);
  providerFailure = false;
  await pay(makeApp(), order).expect(400);
  expect(calls).toHaveLength(1);
  expect(
    (await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).stripeSessionId,
  ).toBeNull();
});

it('returns 404 for a missing order and 503 for unavailable or malformed authoritative data', async () => {
  const order = await fixture();
  await pay(makeApp(), { ...order, id: randomUUID() }).expect(404);
  await pay(makeApp({ serviceToken: 'wrong'.repeat(10) }), order).expect(503);
  await pay(
    makeApp({}, async () => {
      throw new Error('offline');
    }),
    order,
  ).expect(503);
  await pay(
    makeApp({}, async () => Response.json({ data: { totalPln: 1 } })),
    order,
  ).expect(503);
  expect(calls).toHaveLength(0);
});

it('blocks inconsistent source amounts and provider responses with an auditable review state', async () => {
  const order = await fixture();
  await orders.order.update({ where: { id: order.id }, data: { totalPln: 1, subtotalPln: 1 } });
  await pay(makeApp(), order).expect(503);
  expect(calls).toHaveLength(0);
  await orders.order.update({
    where: { id: order.id },
    data: { totalPln: 35000, subtotalPln: 35000 },
  });
  badAmount = true;
  await pay(makeApp(), order).expect(409);
  expect(
    (await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).requiresReview,
  ).toBe(true);
  expect(logs.error).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: order.id, reason: 'STRIPE_SESSION_MISMATCH' }),
    expect.any(String),
  );
  const logText = JSON.stringify([
    logs.info.mock.calls,
    logs.error.mock.calls,
    logs.warn.mock.calls,
  ]);
  expect(logText).not.toMatch(/sk_test_|checkout\.stripe\.com|Not sent to Stripe|private provider/);
});

it('never opens a new session or cancels the order based only on a local expired date or a closed session', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  time = new Date(Number(session.expires_at) * 1000 + 1);
  const response = await pay(makeApp(), order).expect(409);
  expect(response.body.error.code).toBe('PAYMENT_SESSION_NOT_OPEN');
  expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
  session.status = 'complete';
  session.payment_status = 'paid';
  await pay(makeApp(), order).expect(409);
  expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
});

it('enforces ten checkout requests per user per hour across service instances', async () => {
  const order = await fixture();
  for (let i = 0; i < 10; i++)
    expect((await pay(makeApp(), order)).status).toBe(i === 0 ? 201 : 200);
  const limited = await pay(makeApp(), order).expect(429);
  expect(limited.headers['retry-after']).toBeDefined();
  expect(calls).toHaveLength(10);
  const redisKeys = await redis.keys('rate-limit:payments:checkout:*');
  expect(redisKeys.every((key) => !key.includes(order.userId))).toBe(true);
});

it('protects internal metrics and exposes dependency readiness', async () => {
  const app = makeApp();
  await request(app).get('/health/ready').expect(200);
  await request(app).get('/internal/outbox/metrics').expect(403);
  const response = await request(app)
    .get('/internal/outbox/metrics')
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(response.body.data).toEqual({ pending: 0, published: 0, dead: 0 });
});

it('blocks a changed durable intent before another provider call', async () => {
  const order = await fixture();
  providerFailure = true;
  await pay(makeApp(), order).expect(503);
  await db.payment.update({
    where: { orderId: order.id },
    data: { sessionCreateRequest: { expires_at: 1 } },
  });
  providerFailure = false;
  await pay(makeApp(), order).expect(409);
  expect(calls).toHaveLength(1);
  expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).failureReason).toBe(
    'CHECKOUT_INTENT_MISMATCH',
  );
});

const signatureSdk = new Stripe('sk_test_signatures');
function webhook(type: string, object: unknown, id = `evt_${randomUUID()}`) {
  const raw = JSON.stringify(
    {
      id,
      object: 'event',
      type,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object },
    },
    null,
    2,
  );
  const signature = signatureSdk.webhooks.generateTestHeaderString({
    payload: raw,
    secret: config.webhookSecret,
  });
  return { raw, signature, id };
}
const sendWebhook = (event: ReturnType<typeof webhook>) =>
  request(makeApp())
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', event.signature)
    .send(event.raw);

it('rejects missing, forged and modified signatures without recording a payment effect', async () => {
  const order = await fixture();
  await pay(makeApp(), order).expect(201);
  const before = await db.outboxEvent.count();
  const event = webhook('checkout.session.completed', {});
  await request(makeApp()).post('/api/v1/payments/webhook').send({}).expect(400);
  await sendWebhook({ ...event, signature: 't=1,v1=forged' }).expect(400);
  await sendWebhook({ ...event, raw: `${event.raw} ` }).expect(400);
  expect(await db.outboxEvent.count()).toBe(before);
  expect(await db.processedWebhook.findUnique({ where: { stripeEventId: event.id } })).toBeNull();
});

it('atomically deduplicates success, restores a missing session ID and ignores delayed failure/expiration', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = 'pi_test_success';
  await db.payment.update({
    where: { orderId: order.id },
    data: { stripeSessionId: null, requiresReview: true },
  });
  const event = webhook('checkout.session.completed', session);
  await sendWebhook(event).expect(200);
  await sendWebhook(event).expect(200);
  await Promise.all([
    sendWebhook(webhook('checkout.session.completed', session)).expect(200),
    sendWebhook(webhook('checkout.session.completed', session)).expect(200),
  ]);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment).toMatchObject({
    status: 'SUCCEEDED',
    stripeSessionId: session.id,
    requiresReview: false,
    eventSequence: 1,
  });
  expect(await db.outboxEvent.count({ where: { aggregateId: payment.id } })).toBe(1);
  const failed = {
    id: 'pi_test_success',
    amount: 35000,
    currency: 'pln',
    metadata: session.metadata,
  };
  await sendWebhook(webhook('payment_intent.payment_failed', failed)).expect(200);
  session.status = 'expired';
  session.payment_status = 'unpaid';
  await sendWebhook(webhook('checkout.session.expired', session)).expect(200);
  expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
    'SUCCEEDED',
  );
  expect(await db.outboxEvent.count({ where: { aggregateId: payment.id } })).toBe(1);
});

it('records failed attempts without closing a session and accepts a later successful card', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  await sendWebhook(
    webhook('payment_intent.payment_failed', {
      id: 'pi_test_retry',
      amount: 35000,
      currency: 'pln',
      metadata: session.metadata,
    }),
  ).expect(200);
  let payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment).toMatchObject({ status: 'CREATED', failureReason: 'CARD_ATTEMPT_FAILED' });
  await pay(makeApp(), order).expect(200);
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = 'pi_test_retry';
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  payment = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
  expect(payment).toMatchObject({ status: 'SUCCEEDED', failureReason: null, eventSequence: 2 });
});

it('rolls back the payment and receipt if its outbox insert fails, then accepts provider retry', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'expired';
  const event = webhook('checkout.session.expired', session);
  await db.$executeRawUnsafe(
    `CREATE FUNCTION "${schemas.payments}".reject_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated outbox failure'; END $$`,
  );
  await db.$executeRawUnsafe(
    `CREATE TRIGGER reject_outbox BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION "${schemas.payments}".reject_outbox()`,
  );
  try {
    await sendWebhook(event).expect(500);
    expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe(
      'CREATED',
    );
    expect(await db.processedWebhook.findUnique({ where: { stripeEventId: event.id } })).toBeNull();
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER reject_outbox ON "OutboxEvent"');
    await db.$executeRawUnsafe(`DROP FUNCTION "${schemas.payments}".reject_outbox()`);
  }
  await sendWebhook(event).expect(200);
  expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe(
    'EXPIRED',
  );
});

it('rejects amount mismatches and records a full refund once after a confirmed payment', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = 'pi_test_refund';
  session.amount_total = 1;
  const bad = webhook('checkout.session.completed', session);
  await sendWebhook(bad).expect(400);
  expect(await db.processedWebhook.findUnique({ where: { stripeEventId: bad.id } })).toBeNull();
  session.amount_total = 35000;
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  const charge = {
    id: 'ch_test_refund',
    payment_intent: 'pi_test_refund',
    metadata: session.metadata,
    amount: 35000,
    amount_refunded: 35000,
    currency: 'pln',
    refunded: true,
  };
  const event = webhook('charge.refunded', charge);
  await sendWebhook(event).expect(200);
  await sendWebhook(event).expect(200);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment.status).toBe('REFUNDED');
  expect(
    await db.outboxEvent.count({ where: { aggregateId: payment.id, type: 'payment.refunded' } }),
  ).toBe(1);
});
