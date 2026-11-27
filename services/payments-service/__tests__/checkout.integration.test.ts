import { resetDatabase } from '@nutriplan/testing';
import { issueAccessToken } from '@nutriplan/common';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import pg from 'pg';
import request from 'supertest';
import Stripe from 'stripe';
import { Redis } from 'ioredis';
import { jest } from '@jest/globals';
import { paymentsDatabaseUrl } from '../../../scripts/payments-database.ts';
import { createOrdersDatabase } from '../../orders-service/src/database.ts';
import { createOrdersApp } from '../../orders-service/src/app.ts';
import { createPaymentsDatabase } from '../src/database.ts';
import { createPaymentsApp } from '../src/app.ts';
import { MockProvider } from '../src/mock-provider.ts';
import { STRIPE_API_VERSION, type PaymentProvider } from '../src/stripe.ts';
import { reconcilePayments, RECONCILIATION_INTERVAL_MS } from '../src/reconciliation.ts';
import { createSagaConsumer, SAGA_GROUP } from '../../orders-service/src/saga-consumer.ts';
import { applySagaEvent } from '../../orders-service/src/saga.ts';
import { processRenewalCharges } from '../../orders-service/src/subscription-renewals.ts';
import { publishPaymentEvents } from '../src/outbox.ts';
import { publishOrderEvents } from '../../orders-service/src/outbox.ts';
import { EventBus } from '@nutriplan/common';
import { processCancellations } from '../../orders-service/src/cancellations.ts';
import {
  createCompensationConsumer,
  processCompensations,
} from '../src/cancellation-compensation.ts';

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
  subscriptionCheckoutEnabled: false,
};
type FakeSession = Record<string, unknown> & { id: string };
const sessions = new Map<string, FakeSession>();
const intents = new Map<string, { body: string; session: FakeSession }>();
const renewalIntents = new Map<string, Stripe.PaymentIntent>();
const renewalKeys = new Map<string, string>();
let loseRenewalConfirmation = false;
let renewalConfirmationStatus: Stripe.PaymentIntent['status'] = 'succeeded';
const refunds = new Map<string, Stripe.Refund>();
const refundKeys = new Map<string, string>();
const calls: { method: string; path: string; key?: string; body: string; version?: string }[] = [];
let providerFailure = false;
let badAmount = false;
let onCreate: (() => Promise<void>) | undefined;
let onExpire: ((session: FakeSession) => void) | undefined;
let expireResponseLost = false;
let onRefund: (() => Promise<void>) | undefined;
let loseRefundResponse = false;
let nextRefundStatus: Stripe.Refund['status'] = 'succeeded';
let stripe: PaymentProvider;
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
  issueAccessToken({ id: id, role: role }, config.jwtSecret);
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
          ? [
              '202611110001_payments',
              '202611110002_webhook_sequence',
              '202611110003_payment_card_summary',
              '202611250001_refund_requests',
              '202611250002_checkout_closures',
              '202611260001_payment_mandate',
              '202611260002_renewal_payments',
            ]
          : [
              '202611110001_orders',
              '202611110002_order_states',
              '202611110003_saga',
              '202611250001_discount_codes',
              '202611250002_checkout_cancellations',
              '202611260001_subscriptions',
              '202611260002_subscription_reminders',
              '202611260003_subscription_orders',
              '202611260004_renewal_payment_jobs',
            ];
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
    const pathname = new URL(req.url!, 'http://localhost').pathname;
    if (pathname.startsWith('/v1/payment_intents')) {
      const params = new URLSearchParams(raw);
      const existing = renewalKeys.get(key ?? '');
      if (existing) {
        res.end(JSON.stringify(renewalIntents.get(existing)));
        return;
      }
      if (pathname === '/v1/payment_intents') {
        const intent = {
          id: `pi_test_${randomUUID().replaceAll('-', '')}`,
          object: 'payment_intent',
          livemode: false,
          status: 'requires_confirmation',
          amount: Number(params.get('amount')),
          amount_received: 0,
          currency: params.get('currency'),
          customer: params.get('customer'),
          payment_method: params.get('payment_method'),
          metadata: Object.fromEntries(
            ['userId', 'orderId', 'paymentId', 'renewalMandateId'].map((field) => [
              field,
              params.get('metadata[' + field + ']'),
            ]),
          ),
        } as Stripe.PaymentIntent;
        renewalIntents.set(intent.id, intent);
        renewalKeys.set(key!, intent.id);
        res.end(JSON.stringify(intent));
        return;
      }
      const intent = renewalIntents.get(pathname.split('/')[3]);
      if (!intent) {
        res.writeHead(404).end(JSON.stringify({ error: { type: 'invalid_request_error' } }));
        return;
      }
      if (pathname.endsWith('/confirm')) {
        intent.status = renewalConfirmationStatus;
        intent.amount_received = intent.status === 'succeeded' ? intent.amount : 0;
        renewalKeys.set(key!, intent.id);
        if (loseRenewalConfirmation) {
          res.writeHead(503).end(JSON.stringify({ error: { type: 'api_error' } }));
          return;
        }
      }
      if (pathname.endsWith('/cancel') && intent.status !== 'succeeded') intent.status = 'canceled';
      res.end(JSON.stringify(intent));
      return;
    }
    if (req.method === 'POST' && pathname.endsWith('/expire')) {
      const session = sessions.get(pathname.split('/').at(-2)!);
      if (session) onExpire?.(session);
      if (!session || session.status !== 'open') {
        res.writeHead(400).end(JSON.stringify({ error: { type: 'invalid_request_error' } }));
        return;
      }
      session.status = 'expired';
      session.url = null;
      if (expireResponseLost) {
        res.writeHead(503).end(JSON.stringify({ error: { type: 'api_error' } }));
        return;
      }
      res.end(JSON.stringify(session));
      return;
    }
    if (pathname.startsWith('/v1/refunds')) {
      if (req.method === 'GET') {
        const refund = refunds.get(pathname.split('/').at(-1)!);
        res.writeHead(refund ? 200 : 404);
        res.end(JSON.stringify(refund ?? { error: { message: 'missing' } }));
        return;
      }
      const existing = refundKeys.get(key!);
      if (existing) {
        res.end(JSON.stringify(refunds.get(existing)));
        return;
      }
      const params = new URLSearchParams(raw);
      const refund = {
        id: `re_test_${randomUUID().replaceAll('-', '')}`,
        object: 'refund',
        amount: Number(params.get('amount')),
        currency: 'pln',
        status: nextRefundStatus,
        payment_intent: params.get('payment_intent'),
        metadata: { refundId: params.get('metadata[refundId]') },
      } as Stripe.Refund;
      refundKeys.set(key!, refund.id);
      refunds.set(refund.id, refund);
      if (onRefund) await onRefund();
      if (loseRefundResponse) {
        // The processor accepted the request but the caller received no refund object.
        res.writeHead(503).end(JSON.stringify({ error: { type: 'api_error' } }));
      } else res.end(JSON.stringify(refund));
      return;
    }
    if (req.method === 'GET') {
      const session = sessions.get(
        new URL(req.url!, 'http://localhost').pathname.split('/').at(-1)!,
      );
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
  const sdk = new Stripe('sk_test_fixture', {
    host: '127.0.0.1',
    port,
    protocol: 'http',
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    telemetry: false,
  });
  stripe = {
    create: sdk.checkout.sessions.create.bind(sdk.checkout.sessions),
    retrieve: sdk.checkout.sessions.retrieve.bind(sdk.checkout.sessions),
    expire: sdk.checkout.sessions.expire.bind(sdk.checkout.sessions),
    refunds: sdk.refunds,
    paymentIntents: sdk.paymentIntents,
  };
  await redis.ping();
});

beforeEach(async () => {
  await resetDatabase(admin, schemas.payments);
  await resetDatabase(admin, schemas.orders);
  await redis.flushdb();
  sessions.clear();
  intents.clear();
  renewalIntents.clear();
  renewalKeys.clear();
  loseRenewalConfirmation = false;
  renewalConfirmationStatus = 'succeeded';
  refunds.clear();
  refundKeys.clear();
  time = new Date();
  calls.length = 0;
  providerFailure = false;
  badAmount = false;
  onCreate = undefined;
  onExpire = undefined;
  expireResponseLost = false;
  onRefund = undefined;
  loseRefundResponse = false;
  nextRefundStatus = 'succeeded';
  for (const method of Object.values(logs)) method.mockClear();
});
afterAll(async () => {
  if (ordersServer) await close(ordersServer);
  if (stripeServer) await close(stripeServer);
  await Promise.all([db.$disconnect(), orders.$disconnect(), redis.quit()]);
  for (const schema of Object.values(schemas)) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});

async function fixture({
  amountPln = 35000,
  userId = randomUUID(),
  monday = false,
  days = 5,
} = {}) {
  const id = randomUUID();
  const start = new Date(new Date(time.getTime() + days * 86400000).toISOString().slice(0, 10));
  if (monday) start.setUTCDate(start.getUTCDate() + ((8 - start.getUTCDay()) % 7));
  return orders.order.create({
    data: {
      id,
      userId,
      mealPlanId: randomUUID(),
      orderNumber: `TEST-${id}`,
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      subtotalPln: amountPln,
      totalPln: amountPln,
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
            unitPricePln:
              Math.floor(amountPln / 35) + (day === 0 && slot === 'BREAKFAST' ? amountPln % 35 : 0),
          })),
        ).flat(),
      },
      history: { create: { to: 'PENDING_PAYMENT', reason: 'fixture' } },
    },
  });
}

const makeMockApp = () =>
  createPaymentsApp({
    db,
    redis,
    config: { ...config, nodeEnv: 'test', stripeMock: true, stripeSecretKey: '' },
    stripe: new MockProvider(() => new Date(time)),
    now: () => new Date(time),
    logger: logs,
  });

it('uses the local mock for timed-out, declined and successful attempts on the owner’s session', async () => {
  const order = await fixture();
  const app = makeMockApp();
  const { body } = await pay(app, order).expect(201);
  const { sessionId, url } = body.data;
  expect(sessionId).toMatch(/^cs_test_mock_[a-f0-9]{64}$/);
  expect(url).toBe(`https://checkout.mock.invalid/sessions/${sessionId}`);
  const path = `/api/v1/payments/mock/complete/${sessionId}`;
  const complete = (outcome: string) =>
    request(app).post(path).auth(token(order.userId), { type: 'bearer' }).send({ outcome });
  const payment = () => db.payment.findUniqueOrThrow({ where: { orderId: order.id } });

  await request(app).post(path).send({ outcome: 'success' }).expect(401);
  await request(app)
    .post(path)
    .auth(token(order.userId), { type: 'bearer' })
    .send({ outcome: 'success', amountPln: 1 })
    .expect(400);
  await request(app)
    .post('/api/v1/payments/mock/complete/invalid')
    .auth(token(order.userId), { type: 'bearer' })
    .send({ outcome: 'success' })
    .expect(400);
  await request(app)
    .post(path)
    .auth(token(randomUUID(), 'ADMIN'), { type: 'bearer' })
    .send({ outcome: 'success' })
    .expect(403);
  await request(makeApp())
    .post(path)
    .auth(token(order.userId), { type: 'bearer' })
    .send({ outcome: 'success' })
    .expect(404);
  await request(app).post('/api/v1/payments/webhook').send({}).expect(404);
  await complete('timeout').expect(503);
  expect(await payment()).toMatchObject({ status: 'CREATED', eventSequence: 0 });
  await complete('declined').expect(200);
  expect(await payment()).toMatchObject({
    status: 'CREATED',
    failureReason: 'CARD_ATTEMPT_FAILED',
  });
  await complete('success').expect(200);
  await complete('success').expect(200);
  expect(await payment()).toMatchObject({
    status: 'SUCCEEDED',
    failureReason: null,
    eventSequence: 2,
  });
  expect(await db.outboxEvent.count({ where: { type: 'payment.succeeded' } })).toBe(1);
  expect(calls).toHaveLength(0);
});

it('expires a mock session and rejects later completion', async () => {
  const order = await fixture();
  const app = makeMockApp();
  const { body } = await pay(app, order).expect(201);
  const complete = (outcome: string) =>
    request(app)
      .post(`/api/v1/payments/mock/complete/${body.data.sessionId}`)
      .auth(token(order.userId), { type: 'bearer' })
      .send({ outcome });
  await complete('expired').expect(200);
  await complete('success').expect(409);
  expect(await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({
    status: 'EXPIRED',
    eventSequence: 1,
  });
  expect(calls).toHaveLength(0);
});

it('sends the verified discounted total to Stripe unchanged', async () => {
  const order = await fixture();
  const updated = await orders.order.update({
    where: { id: order.id },
    data: { discountPln: 3501, totalPln: 31499 },
  });
  const response = await pay(makeApp(), updated).expect(201);
  expect(response.body.data.amountPln).toBe(31499);
  const params = new URLSearchParams(calls[0].body);
  expect(params.get('line_items[0][price_data][unit_amount]')).toBe('31499');
  expect(params.has('line_items[1][quantity]')).toBe(false);
  expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).amountPln).toBe(
    31499,
  );
});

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
  for (const role of ['CLIENT', 'COURIER', 'ADMIN'])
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

it('accepts exactly 5000 PLN and rejects an over-limit snapshot before creating an intent', async () => {
  const over = await fixture({ amountPln: 500_001 });
  const response = await pay(makeApp(), over).expect(400);
  expect(response.body.error.message).toContain('5000 zł');
  expect(await db.payment.findUnique({ where: { orderId: over.id } })).toBeNull();
  expect(calls).toHaveLength(0);
  const atLimit = await fixture({ amountPln: 500_000 });
  const accepted = await pay(makeApp(), atLimit).expect(201);
  expect(accepted.body.data.amountPln).toBe(500_000);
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

it('binds recurring consent to one immutable test Checkout and verifies the saved payment method independently', async () => {
  const order = await fixture({ monday: true });
  const input = { accepted: true, termsVersion: 'weekly-v1', maxTotalPln: 40000 };
  const send = (app: ReturnType<typeof makeApp>, recurringConsent: object, role = 'CLIENT') =>
    request(app)
      .post('/api/v1/payments/checkout')
      .auth(token(order.userId, role), { type: 'bearer' })
      .send({ orderId: order.id, recurringConsent });
  const enabled = makeApp({ subscriptionCheckoutEnabled: true });
  const path = `/api/v1/payments/${order.id}/options`;
  const options = (app: ReturnType<typeof makeApp>, accessToken = token(order.userId)) =>
    request(app).get(path).auth(accessToken, { type: 'bearer' });
  await request(enabled).get(path).expect(401);
  await options(enabled, token(randomUUID(), 'ADMIN')).expect(403);
  expect((await options(makeApp()).expect(200)).body.data).toEqual({
    eligibility: 'DISABLED',
    started: false,
    recurringConsent: null,
  });
  expect((await options(enabled).expect(200)).body.data).toEqual({
    eligibility: 'AVAILABLE',
    started: false,
    recurringConsent: null,
  });
  await send(makeApp(), input).expect(409);
  await send(enabled, input, 'ADMIN').expect(403);
  await send(enabled, { ...input, accepted: false }).expect(400);
  const first = await send(enabled, input).expect(201);
  const resumed = await options(enabled).expect(200);
  expect(resumed.headers['cache-control']).toBe('no-store');
  expect(resumed.body.data).toEqual({
    eligibility: 'AVAILABLE',
    started: true,
    recurringConsent: input,
  });
  await send(enabled, { ...input, maxTotalPln: 40001 }).expect(409);
  await pay(enabled, order).expect(409);
  await send(enabled, input).expect(200);
  const requestParams = new URLSearchParams(calls.find((call) => call.method === 'POST')!.body);
  expect(requestParams.get('payment_intent_data[setup_future_usage]')).toBe('off_session');
  expect(requestParams.get('customer_creation')).toBe('always');
  const paymentId = first.body.data.paymentId;
  expect(await db.paymentMandate.findUnique({ where: { paymentId } })).toMatchObject({
    maxTotalPln: 40000,
    termsVersion: input.termsVersion,
    verifiedAt: null,
  });
  const session = sessions.get(first.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.customer = 'cus_test_renewal';
  const intent = {
    id: 'pi_test_renewal',
    livemode: false,
    status: 'succeeded',
    customer: 'cus_other',
    setup_future_usage: 'off_session',
    amount: 35000,
    amount_received: 35000,
    currency: 'pln',
    payment_method: 'pm_test_renewal',
    metadata: { paymentId, orderId: order.id, userId: order.userId },
  };
  session.payment_intent = intent;
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  expect(await db.paymentMandate.findUnique({ where: { paymentId } })).toMatchObject({
    verifiedAt: null,
  });
  session.payment_intent = { ...intent, customer: session.customer };
  const proof = webhook('checkout.session.completed', session);
  await Promise.all([sendWebhook(proof).expect(200), sendWebhook(proof).expect(200)]);
  expect(await db.paymentMandate.findUnique({ where: { paymentId } })).toMatchObject({
    stripeCustomerId: 'cus_test_renewal',
    stripePaymentMethodId: 'pm_test_renewal',
    verifiedAt: expect.any(Date),
  });
  expect(
    await db.outboxEvent.count({ where: { aggregateId: paymentId, type: 'payment.succeeded' } }),
  ).toBe(1);
  const publicPayment = await request(enabled)
    .get('/api/v1/payments/' + order.id)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(200);
  expect(JSON.stringify(publicPayment.body)).not.toContain('pm_test_renewal');
});

it('activates from verified consent and settles a renewal once despite a lost Stripe response', async () => {
  const original = await fixture({ monday: true });
  const enabled = makeApp({ subscriptionCheckoutEnabled: true });
  const res = await request(enabled)
    .post('/api/v1/payments/checkout')
    .auth(token(original.userId), { type: 'bearer' })
    .send({
      orderId: original.id,
      recurringConsent: { termsVersion: 'weekly-v1', accepted: true, maxTotalPln: 40000 },
    })
    .expect(201);
  const { paymentId, sessionId } = res.body.data;
  const session = sessions.get(sessionId)!;
  Object.assign(session, {
    status: 'complete',
    payment_status: 'paid',
    customer: 'cus_test_subscription',
    payment_intent: {
      id: 'pi_test_initial',
      livemode: false,
      status: 'succeeded',
      customer: 'cus_test_subscription',
      setup_future_usage: 'off_session',
      amount: original.totalPln,
      amount_received: original.totalPln,
      currency: 'pln',
      payment_method: 'pm_test_subscription',
      metadata: { orderId: original.id, userId: original.userId, paymentId },
    },
  });
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  const ordersConfig = {
    ...config,
    usersUrl: 'http://users.test',
    recommendationsUrl: 'http://reco.test',
    paymentsUrl: 'http://payments.test',
    subscriptionBillingEnabled: true,
  };
  const callPayments: typeof fetch = async (resource, init) => {
    const url = new URL(String(resource));
    const call = (
      init?.method === 'POST'
        ? request(enabled).post(url.pathname)
        : request(enabled).get(url.pathname)
    ).set('X-Service-Token', config.serviceToken);
    if (init?.headers && new Headers(init.headers as HeadersInit).get('X-Correlation-Id'))
      call.set(
        'X-Correlation-Id',
        new Headers(init.headers as HeadersInit).get('X-Correlation-Id')!,
      );
    const response = await call;
    return Response.json(response.body, { status: response.status });
  };
  const settle = async (id: string, type = 'payment.succeeded') => {
    const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: id, type } });
    await applySagaEvent(orders, ordersConfig, event.payload, {
      fetchImpl: callPayments,
      now: time,
    });
  };
  await settle(paymentId);
  await settle(paymentId);
  const subscription = await orders.subscription.findUniqueOrThrow({
    where: { initialOrderId: original.id },
  });
  expect(subscription).toMatchObject({
    userId: original.userId,
    maxTotalPln: 40000,
    status: 'ACTIVE',
    paymentMandateId: paymentId,
  });
  const pending = await fixture({ userId: original.userId, monday: true });
  const renewal = await orders.order.update({
    where: { id: pending.id },
    data: { renewalSubscriptionId: subscription.id, nextRenewalPaymentAt: new Date() },
  });
  const path = `/internal/payments/${renewal.id}/renewal`;
  await request(enabled).post(path).expect(403);
  await request(enabled)
    .post(path)
    .set('X-Service-Token', config.serviceToken)
    .send({ amount: 1 })
    .expect(400);
  await pay(enabled, renewal).expect(409);
  loseRenewalConfirmation = true;
  await Promise.all([
    processRenewalCharges(orders, ordersConfig, callPayments),
    processRenewalCharges(orders, ordersConfig, callPayments),
  ]);
  const settled = await db.payment.findUniqueOrThrow({ where: { orderId: renewal.id } });
  expect(settled).toMatchObject({
    renewalMandateId: paymentId,
    status: 'SUCCEEDED',
    stripeSessionId: null,
    eventSequence: 1,
  });
  await settle(settled.id);
  expect(await orders.order.findUnique({ where: { id: renewal.id } })).toMatchObject({
    status: 'CONFIRMED',
    nextRenewalPaymentAt: null,
  });
  expect(renewalIntents.size).toBe(1);
  const confirmation = calls.filter((call) => call.path.endsWith('/confirm'));
  expect(confirmation).toHaveLength(1);
  expect(new URLSearchParams(confirmation[0].body).get('off_session')).toBe('true');
  await request(enabled).post(path).set('X-Service-Token', config.serviceToken).expect(200);
  expect(calls.filter((call) => call.path.endsWith('/confirm'))).toHaveLength(1);
  const refunded = await request(enabled)
    .post(`/api/v1/admin/payments/${settled.id}/refund`)
    .auth(token(randomUUID(), 'ADMIN'), { type: 'bearer' })
    .set('Idempotency-Key', randomUUID())
    .send({ full: true })
    .expect(201);
  expect(refunded.body.data).toMatchObject({ status: 'SUCCEEDED' });
  await settle(settled.id, 'payment.refunded');
  expect(await orders.order.findUnique({ where: { id: renewal.id } })).toMatchObject({
    status: 'REFUNDED',
  });

  loseRenewalConfirmation = false;
  renewalConfirmationStatus = 'requires_action';
  const next = await fixture({ userId: original.userId, monday: true, days: 12 });
  await orders.order.update({
    where: { id: next.id },
    data: {
      renewalSubscriptionId: subscription.id,
      nextRenewalPaymentAt: new Date(),
    },
  });
  await processRenewalCharges(orders, ordersConfig, callPayments);
  const failed = await db.payment.findUniqueOrThrow({ where: { orderId: next.id } });
  expect(failed.status).toBe('FAILED');
  expect(
    await db.outboxEvent.count({ where: { aggregateId: failed.id, type: 'payment.failed' } }),
  ).toBe(1);
  expect(await orders.subscription.findUnique({ where: { id: subscription.id } })).toMatchObject({
    status: 'PAUSED',
  });
  expect(await orders.order.findUnique({ where: { id: next.id } })).toMatchObject({
    status: 'PENDING_PAYMENT',
    nextRenewalPaymentAt: null,
  });
  await sendWebhook(
    webhook('payment_intent.payment_failed', renewalIntents.get(failed.stripePaymentIntentId!)!),
  ).expect(200);
  expect(
    await db.outboxEvent.count({ where: { aggregateId: failed.id, type: 'payment.failed' } }),
  ).toBe(1);
});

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

it('alerts once at the sixth distinct failure in 24 hours across concurrent payments for one user', async () => {
  const userId = randomUUID();
  const attempts = [];
  for (let i = 0; i < 2; i++) {
    const order = await fixture({ userId });
    const result = await pay(makeApp(), order).expect(201);
    const session = sessions.get(result.body.data.sessionId)!;
    attempts.push({
      id: `pi_test_failure_${i}`,
      amount: order.totalPln,
      currency: 'pln',
      metadata: session.metadata,
    });
  }
  await sendWebhook(webhook('payment_intent.payment_failed', attempts[0])).expect(200);
  await db.outboxEvent.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 3600000) } });
  for (let i = 0; i < 5; i++)
    await sendWebhook(webhook('payment_intent.payment_failed', attempts[i % 2])).expect(200);
  const alerts = () =>
    logs.error.mock.calls.filter(([, message]) => message === 'Payment failure threshold reached');
  expect(alerts()).toHaveLength(0);
  const next = webhook('payment_intent.payment_failed', attempts[0]);
  await Promise.all([
    sendWebhook(next).expect(200),
    sendWebhook(webhook('payment_intent.payment_failed', attempts[1])).expect(200),
  ]);
  await sendWebhook(next).expect(200);
  expect(alerts()).toEqual([
    [expect.objectContaining({ userId, failedAttempts: 6 }), 'Payment failure threshold reached'],
  ]);
  expect(await db.outboxEvent.count({ where: { type: 'payment.failed' } })).toBe(8);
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
  const order = await fixture({ amountPln: 150_000 });
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = 'pi_test_refund';
  session.amount_total = 1;
  const bad = webhook('checkout.session.completed', session);
  await sendWebhook(bad).expect(400);
  expect(await db.processedWebhook.findUnique({ where: { stripeEventId: bad.id } })).toBeNull();
  expect(await db.outboxEvent.count({ where: { type: 'payment.succeeded' } })).toBe(0);
  expect(await db.payment.findUnique({ where: { orderId: order.id } })).toMatchObject({
    status: 'CREATED',
  });
  expect(await orders.order.findUnique({ where: { id: order.id } })).toMatchObject({
    status: 'PENDING_PAYMENT',
  });
  expect(logs.error).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: order.id, reason: 'STRIPE_AMOUNT_MISMATCH' }),
    'Payment observation rejected',
  );
  session.amount_total = order.totalPln;
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  const charge = {
    id: 'ch_test_refund',
    payment_intent: 'pi_test_refund',
    metadata: session.metadata,
    amount: order.totalPln,
    amount_refunded: order.totalPln,
    currency: 'pln',
    refunded: true,
    payment_method_details: { card: { number: '4111111111111111' } },
    ignored: 'sk_test_audit_canary',
  };
  const alerts = () =>
    logs.error.mock.calls.filter(([, message]) => message === 'Large payment refund observed');
  await sendWebhook(
    webhook('charge.refunded', { ...charge, amount_refunded: 100_000, refunded: false }),
  ).expect(200);
  expect(alerts()).toHaveLength(0);
  const event = webhook('charge.refunded', charge);
  await sendWebhook(event).expect(200);
  await sendWebhook(event).expect(200);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment.status).toBe('SUCCEEDED');
  expect(payment.observedRefundedPln).toBe(order.totalPln);
  expect(alerts()).toEqual([
    [
      expect.objectContaining({ orderId: order.id, refundAmount: 150_000 }),
      'Large payment refund observed',
    ],
  ]);
  expect(logs.info).toHaveBeenCalledWith(
    expect.objectContaining({ route: '/api/v1/payments/webhook', method: 'POST', statusCode: 400 }),
    'Payment API request completed',
  );
  expect(JSON.stringify(Object.values(logs).map((method) => method.mock.calls))).not.toMatch(
    /4111111111111111|sk_test_audit_canary|stripe-signature/,
  );
  const external = {
    id: 're_test_external',
    object: 'refund',
    amount: order.totalPln,
    currency: 'pln',
    payment_intent: 'pi_test_refund',
    status: 'pending',
    metadata: {},
  } as Stripe.Refund;
  refunds.set(external.id, external);
  await sendWebhook(webhook('refund.created', external)).expect(200);
  expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
    'SUCCEEDED',
  );
  external.status = 'succeeded';
  await sendWebhook(webhook('refund.updated', external)).expect(200);
  await sendWebhook(webhook('refund.updated', external)).expect(200);
  expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
    'REFUNDED',
  );
  expect(await db.refund.count({ where: { paymentId: payment.id } })).toBe(1);
  expect(
    await db.outboxEvent.count({ where: { aggregateId: payment.id, type: 'payment.refunded' } }),
  ).toBe(1);
});

async function paidFixture() {
  const order = await fixture();
  const checkout = await pay(makeApp(), order).expect(201);
  const session = sessions.get(checkout.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = 'pi_test_admin_refund';
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  return { order, payment };
}

const refundPost = (id: string, key: string, role = 'ADMIN') =>
  request(makeApp())
    .post(`/api/v1/admin/payments/${id}/refund`)
    .auth(token(randomUUID(), role), { type: 'bearer' })
    .set('Idempotency-Key', key);

it('restricts refunds to admins and rejects malformed or excessive amounts', async () => {
  const { payment } = await paidFixture();
  const key = randomUUID();
  await request(makeApp()).post(`/api/v1/admin/payments/${payment.id}/refund`).send({}).expect(401);
  for (const role of ['CLIENT', 'COURIER'])
    await refundPost(payment.id, key, role).send({}).expect(403);
  await refundPost(payment.id, 'invalid').send({}).expect(400);
  await refundPost(payment.id, key).send({ amountPln: 1.1 }).expect(400);
  await refundPost(payment.id, key)
    .send({ amountPln: payment.amountPln + 1 })
    .expect(400);
  await refundPost(payment.id, key).send({ stripeRefundId: 'injected' }).expect(400);
  await refundPost(payment.id, key).send({}).expect(400);
  await refundPost(payment.id, key).send({ amountPln: 100, full: true }).expect(400);
  await refundPost(payment.id, key).type('text').send('{"amountPln":100}').expect(400);
  expect(refunds.size).toBe(0);
});

it('applies two partial refunds, publishes one final event and updates the order through Streams', async () => {
  const { payment, order } = await paidFixture();
  const firstKey = randomUUID();
  const secondKey = randomUUID();
  const first = await refundPost(payment.id, firstKey).send({ amountPln: 15000 }).expect(201);
  const lookup = `/api/v1/admin/payments/orders/${order.id}`;
  const app = makeApp();
  await request(app).get(lookup).expect(401);
  for (const role of ['CLIENT', 'COURIER'])
    await request(app).get(lookup).auth(token(order.userId, role), { type: 'bearer' }).expect(403);
  const admin = token(randomUUID(), 'ADMIN');
  await request(app)
    .get('/api/v1/admin/payments/orders/invalid')
    .auth(admin, { type: 'bearer' })
    .expect(400);
  await request(app)
    .get(`/api/v1/admin/payments/orders/${randomUUID()}`)
    .auth(admin, { type: 'bearer' })
    .expect(404);
  const summary = await request(app).get(lookup).auth(admin, { type: 'bearer' }).expect(200);
  expect(summary.headers['cache-control']).toBe('no-store');
  expect(summary.body.data).toMatchObject({
    id: payment.id,
    orderId: order.id,
    hasPendingRefund: false,
    availableRefundPln: 20000,
    refunds: [{ id: first.body.data.id, amountPln: 15000, status: 'SUCCEEDED' }],
  });
  expect(summary.body.data).not.toHaveProperty('card');
  expect(summary.body.data).not.toHaveProperty('stripePaymentIntentId');
  expect(summary.body.data.refunds[0]).not.toHaveProperty('requestKey');
  expect(first.body.data).toMatchObject({ amountPln: 15000, status: 'SUCCEEDED' });
  expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
    'SUCCEEDED',
  );
  expect(await db.outboxEvent.count({ where: { type: 'payment.refunded' } })).toBe(0);
  const second = await refundPost(payment.id, secondKey).send({ amountPln: 20000 }).expect(201);
  expect(second.body.data).toMatchObject({ amountPln: 20000, status: 'SUCCEEDED' });
  const replay = await refundPost(payment.id, secondKey).send({ amountPln: 20000 }).expect(200);
  expect(replay.body).toEqual(second.body);
  await refundPost(payment.id, firstKey).send({ amountPln: 16000 }).expect(409);
  await refundPost(payment.id, randomUUID()).send({ amountPln: 1 }).expect(400);
  expect(refunds.size).toBe(2);
  const emitted = await db.outboxEvent.findFirstOrThrow({ where: { type: 'payment.refunded' } });
  const server = createServer(makeApp());
  const paymentsUrl = `http://127.0.0.1:${await listen(server)}`;
  try {
    const pump = createSagaConsumer(
      orders,
      redis,
      { ...config, usersUrl: '', recommendationsUrl: '', paymentsUrl },
      'saga-refund',
      () => {},
    );
    await publishPaymentEvents(db, redis);
    await pump();
    const bus = new EventBus({ publisher: redis });
    await bus.publishStored(emitted.payload);
    await pump();
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'REFUNDED',
    );
    expect(
      await orders.orderStatusHistory.count({ where: { orderId: order.id, to: 'REFUNDED' } }),
    ).toBe(1);
    expect(
      await orders.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.confirmed' } }),
    ).toBe(0);
  } finally {
    await close(server);
  }
});

it('reserves a refund before calling Stripe and retries a lost response with the same provider key', async () => {
  const { payment } = await paidFixture();
  const key = randomUUID();
  const received = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  onRefund = async () => {
    received.resolve();
    await resume.promise;
  };
  loseRefundResponse = true;
  const first = refundPost(payment.id, key)
    .send({ amountPln: 30000 })
    .then((response) => response);
  try {
    await Promise.race([
      received.promise,
      first.then(() => {
        throw new Error('Stripe not called');
      }),
    ]);
    await refundPost(payment.id, randomUUID()).send({ amountPln: 10000 }).expect(400);
  } finally {
    resume.resolve();
  }
  expect((await first).status).toBe(503);
  expect(await db.refund.findFirst({ where: { paymentId: payment.id } })).toMatchObject({
    status: 'REQUESTED',
    stripeRefundId: null,
    amountPln: 30000,
  });
  loseRefundResponse = false;
  const replay = await refundPost(payment.id, key).send({ amountPln: 30000 }).expect(200);
  expect(replay.body.data.status).toBe('SUCCEEDED');
  const requests = calls.filter((call) => call.method === 'POST' && call.path === '/v1/refunds');
  expect(requests).toHaveLength(2);
  expect(requests[0].key).toBe(requests[1].key);
  expect(refunds.size).toBe(1);
});

it('waits for confirmed refund status before publishing and blocks another refund while pending', async () => {
  const { payment } = await paidFixture();
  nextRefundStatus = 'pending';
  const key = randomUUID();
  const request = await refundPost(payment.id, key).send({ full: true }).expect(202);
  expect(request.body.data.status).toBe('PENDING');
  const providerRefund = refunds.get(request.body.data.stripeRefundId)!;
  await refundPost(payment.id, randomUUID()).send({ amountPln: 1 }).expect(400);
  expect(await db.outboxEvent.count({ where: { type: 'payment.refunded' } })).toBe(0);
  providerRefund.status = 'succeeded';
  await sendWebhook(webhook('refund.updated', providerRefund)).expect(200);
  await refundPost(payment.id, key).send({ full: true }).expect(200);
  expect(await db.outboxEvent.count({ where: { type: 'payment.refunded' } })).toBe(1);
});

const cancelOrder = async (
  id: string,
  role = 'ADMIN',
  body: object = { reason: 'Decyzja klienta' },
) =>
  request(ordersServer)
    .post(`/api/v1/admin/orders/${id}/cancel`)
    .auth(token(randomUUID(), role), { type: 'bearer' })
    .send(body);

async function cancelWorkers(
  run: (
    config: typeof config & { usersUrl: string; recommendationsUrl: string; paymentsUrl: string },
  ) => Promise<void>,
) {
  const server = createServer(makeApp());
  const paymentsUrl = `http://127.0.0.1:${await listen(server)}`;
  try {
    await run({ ...config, usersUrl: '', recommendationsUrl: '', paymentsUrl });
  } finally {
    await close(server);
  }
}

it('restricts checkout cancellation to administrators and rejects invalid or already prepared orders', async () => {
  const order = await fixture();
  await request(ordersServer)
    .post(`/api/v1/admin/orders/${order.id}/cancel`)
    .send({ reason: 'Test' })
    .expect(401);
  for (const role of ['CLIENT', 'COURIER'])
    expect((await cancelOrder(order.id, role)).status).toBe(403);
  expect((await cancelOrder(order.id, 'ADMIN', { reason: ' ' })).status).toBe(400);
  expect((await cancelOrder(order.id, 'ADMIN', { reason: 'Test', paid: false })).status).toBe(400);
  await orders.order.update({ where: { id: order.id }, data: { status: 'IN_PREPARATION' } });
  expect((await cancelOrder(order.id)).status).toBe(409);
  expect(await orders.orderCancellation.count()).toBe(0);
});

it('atomically closes checkout without a payment intent and refuses future checkout creation', async () => {
  const order = await fixture();
  expect((await cancelOrder(order.id)).status).toBe(202);
  const history = (role: 'ADMIN' | 'CLIENT') =>
    request(ordersServer)
      .get(`/api/v1/orders/${order.id}/history`)
      .auth(token(order.userId, role), { type: 'bearer' })
      .expect(200);
  expect((await history('ADMIN')).body.meta.cancellationStatus).toBe('PENDING');
  expect((await history('CLIENT')).body.meta).not.toHaveProperty('cancellationStatus');
  await pay(makeApp(), order).expect(409);
  await cancelWorkers(async (workerConfig) => {
    const internal = `/internal/payments/${order.id}/close-checkout`;
    await request(makeApp()).post(internal).send({}).expect(403);
    await request(makeApp())
      .post(internal)
      .set('X-Service-Token', config.serviceToken)
      .send({})
      .expect(200);
    await processCancellations(orders, workerConfig);
    await processCancellations(orders, workerConfig);
  });
  expect((await cancelOrder(order.id)).body.data.status).toBe('CANCELLED');
  expect((await history('ADMIN')).body.meta.cancellationStatus).toBe('COMPLETED');
  expect(await db.payment.count()).toBe(0);
  expect(sessions.size).toBe(0);
  expect(await orders.outboxEvent.count({ where: { type: 'order.cancelled' } })).toBe(1);
});

it('reuses a checkout intent with a lost ID and confirms expiration after a lost response', async () => {
  const order = await fixture();
  const checkout = await pay(makeApp(), order).expect(201);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  await db.payment.update({ where: { id: payment.id }, data: { stripeSessionId: null } });
  expect((await cancelOrder(order.id)).status).toBe(202);
  expireResponseLost = true;
  await cancelWorkers(async (workerConfig) => {
    await processCancellations(orders, workerConfig);
  });
  expect(sessions.size).toBe(1);
  expect(sessions.get(checkout.body.data.sessionId)!.status).toBe('expired');
  expect(await db.payment.findUnique({ where: { id: payment.id } })).toMatchObject({
    stripeSessionId: checkout.body.data.sessionId,
    status: 'EXPIRED',
  });
  expect((await cancelOrder(order.id)).body.data.status).toBe('CANCELLED');
  const creates = calls.filter(
    (call) => call.method === 'POST' && call.path === '/v1/checkout/sessions',
  );
  expect(creates.map(({ key }) => key)).toEqual([order.id, order.id]);
});

it('blocks preparation and retries cancellation without changing order status during a Stripe outage', async () => {
  const order = await fixture();
  await pay(makeApp(), order).expect(201);
  expect((await cancelOrder(order.id)).status).toBe(202);
  providerFailure = true;
  await cancelWorkers(async (workerConfig) => {
    await processCancellations(orders, workerConfig);
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'PENDING_PAYMENT',
    );
    expect(await orders.outboxEvent.count({ where: { type: 'order.cancelled' } })).toBe(0);
    providerFailure = false;
    await processCancellations(
      orders,
      workerConfig,
      fetch,
      undefined,
      new Date(Date.now() + 31000),
    );
  });
  expect((await cancelOrder(order.id)).body.data.status).toBe('CANCELLED');

  const paidOrder = await fixture();
  await orders.order.update({ where: { id: paidOrder.id }, data: { status: 'CONFIRMED' } });
  expect((await cancelOrder(paidOrder.id)).status).toBe(202);
  await request(ordersServer)
    .patch(`/api/v1/admin/orders/${paidOrder.id}/status`)
    .auth(token(randomUUID(), 'ADMIN'), { type: 'bearer' })
    .send({ status: 'IN_PREPARATION', expectedStatus: 'CONFIRMED', reason: 'Test' })
    .expect(409);
});

it('compensates a payment that wins the race against expiration and deduplicates cancellation events', async () => {
  const order = await fixture();
  const paid = await pay(makeApp(), order).expect(201);
  onExpire = (session) => {
    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = 'pi_test_cancel_race';
  };
  expect((await cancelOrder(order.id)).status).toBe(202);
  await cancelWorkers(async (workerConfig) => {
    await processCancellations(orders, workerConfig);
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'CANCELLED',
    );
    expect(sessions.get(paid.body.data.sessionId)!.status).toBe('complete');
    const cancel = await orders.outboxEvent.findFirstOrThrow({
      where: { type: 'order.cancelled' },
    });
    await publishOrderEvents(orders, redis);
    const bus = new EventBus({ publisher: redis });
    await bus.publishStored(cancel.payload);
    await bus.publishStored({ ...(cancel.payload as object), eventId: randomUUID() });
    const pump = createCompensationConsumer(db, redis, workerConfig, 'refund-compensation');
    await pump();
    await processCompensations(db, stripe);
    await pump();
    await processCompensations(db, stripe);
    expect(refunds.size).toBe(1);
    expect(await db.refund.count()).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: 'payment.refunded' } })).toBe(1);
    await publishPaymentEvents(db, redis);
    const saga = createSagaConsumer(orders, redis, workerConfig, 'cancel-race', () => {});
    await saga();
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'REFUNDED',
    );
    expect(await orders.outboxEvent.count({ where: { type: 'order.confirmed' } })).toBe(0);
  });
});

it('scopes payment history to the JWT owner with stable pagination and status filtering', async () => {
  const first = await fixture();
  const second = await fixture();
  const foreign = await fixture();
  await orders.order.update({ where: { id: second.id }, data: { userId: first.userId } });
  second.userId = first.userId;
  await pay(makeApp(), first).expect(201);
  await pay(makeApp(), second).expect(201);
  await pay(makeApp(), foreign).expect(201);
  const sameTime = new Date('2026-01-01T00:00:00Z');
  await db.payment.updateMany({ where: { userId: first.userId }, data: { createdAt: sameTime } });
  await db.payment.update({ where: { orderId: second.id }, data: { status: 'EXPIRED' } });
  const app = makeApp();
  const auth = token(first.userId);
  const get = (query: string) =>
    request(app).get(`/api/v1/payments${query}`).auth(auth, { type: 'bearer' });
  const page1 = await get('?limit=1').expect(200);
  const page2 = await get('?limit=1&page=2').expect(200);
  expect(page1.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
  expect(new Set([page1.body.data[0].orderId, page2.body.data[0].orderId])).toEqual(
    new Set([first.id, second.id]),
  );
  const filtered = await get('?status=EXPIRED').expect(200);
  expect(filtered.body.data.map((p: { orderId: string }) => p.orderId)).toEqual([second.id]);
  for (const query of [
    '?page=0',
    '?limit=101',
    '?page=1.5',
    '?status=WRONG',
    `?userId=${foreign.userId}`,
    '?page=1&page=2',
  ])
    await get(query).expect(400);
  const empty = await request(app)
    .get('/api/v1/payments')
    .auth(token(randomUUID(), 'ADMIN'), { type: 'bearer' })
    .expect(200);
  expect(empty.body.data).toEqual([]);
  expect(empty.body.meta.total).toBe(0);
});

it('protects payment details and internal lookups, including canonical UUIDs and missing records', async () => {
  const order = await fixture();
  await pay(makeApp(), order).expect(201);
  const app = makeApp();
  await request(app).get('/api/v1/payments').expect(401);
  await request(app).get(`/api/v1/payments/${order.id}`).expect(401);
  for (const role of ['CLIENT', 'COURIER', 'ADMIN'])
    await request(app)
      .get(`/api/v1/payments/${order.id}`)
      .auth(token(randomUUID(), role), { type: 'bearer' })
      .expect(403);
  const auth = token(order.userId);
  await request(app)
    .get(`/api/v1/payments/${randomUUID()}`)
    .auth(auth, { type: 'bearer' })
    .expect(404);
  await request(app).get('/api/v1/payments/invalid').auth(auth, { type: 'bearer' }).expect(400);
  const details = await request(app)
    .get(`/api/v1/payments/${order.id.toUpperCase()}`)
    .auth(auth, { type: 'bearer' })
    .expect(200);
  expect(details.headers['cache-control']).toBe('no-store');
  expect(details.body.data.card).toBeNull();
  await request(app)
    .get(`/internal/payments/${order.id}`)
    .auth(auth, { type: 'bearer' })
    .expect(403);
  const internal = await request(app)
    .get(`/internal/payments/${order.id}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(internal.body.data).toMatchObject({
    orderId: order.id,
    userId: order.userId,
    stripeSessionId: expect.stringMatching(/^cs_test_/),
  });
  await request(app)
    .get(`/internal/payments/${randomUUID()}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(404);
});

it('stores and exposes only card brand and last4 while status reads work during a Stripe outage', async () => {
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  session.payment_intent = {
    id: 'pi_test_card',
    latest_charge: {
      payment_method_details: {
        card: {
          brand: 'visa',
          last4: '4242',
          number: '4242424242424242',
          cvc: '123',
          fingerprint: 'private-fingerprint',
          exp_year: 2035,
        },
      },
      billing_details: { name: 'Private test name' },
    },
  };
  await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
  const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
  expect(payment).toMatchObject({ cardLast4: '4242', cardBrand: 'visa', status: 'SUCCEEDED' });
  const callCount = calls.length;
  providerFailure = true;
  const app = makeApp();
  const details = await request(app)
    .get(`/api/v1/payments/${order.id}`)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(200);
  const list = await request(app)
    .get('/api/v1/payments')
    .auth(token(order.userId), { type: 'bearer' })
    .expect(200);
  const internal = await request(app)
    .get(`/internal/payments/${order.id}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(details.body.data.card).toEqual({ last4: '4242', brand: 'visa' });
  const serialized = JSON.stringify([details.body, list.body, internal.body, payment]);
  expect(serialized).not.toMatch(
    /4242424242424242|private-fingerprint|Private test name|exp_year|"cvc"/,
  );
  expect(JSON.stringify([details.body, list.body, internal.body])).not.toMatch(
    /sessionCreateRequest|sessionCreateHash|stripeCreateKey|creationRetryUntil|sk_test_|success_url|failureReason/,
  );
  expect(calls.length).toBe(callCount);
});

describe('payment reconciliation after lost webhooks', () => {
  beforeEach(async () => {
    await db.outboxEvent.deleteMany();
    await db.processedWebhook.deleteMany();
    await db.payment.deleteMany();
  });
  const run = () =>
    reconcilePayments({ db, stripe, config, now: () => new Date(time), logger: logs });
  const advance = (minutes: number) => {
    time = new Date(time.getTime() + minutes * 60000);
  };

  it('resolves a lost success at the next 15 minute sweep and deduplicates a racing webhook', async () => {
    expect(RECONCILIATION_INTERVAL_MS).toBe(15 * 60000);
    const order = await fixture();
    const result = await pay(makeApp(), order).expect(201);
    const session = sessions.get(result.body.data.sessionId)!;
    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = 'pi_test_reconciled';
    advance(15);
    await Promise.all([
      run(),
      sendWebhook(webhook('checkout.session.completed', session)).expect(200),
    ]);
    const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(payment.status).toBe('SUCCEEDED');
    expect(
      await db.outboxEvent.count({ where: { aggregateId: payment.id, type: 'payment.succeeded' } }),
    ).toBe(1);
    expect((await run()).checked).toBe(0);
  });

  it('only expires a session when Stripe confirms expiration', async () => {
    const order = await fixture();
    const result = await pay(makeApp(), order).expect(201);
    expect((await run()).checked).toBe(0);
    advance(61);
    expect((await run()).resolved).toBe(0);
    expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe(
      'CREATED',
    );
    sessions.get(result.body.data.sessionId)!.status = 'expired';
    expect((await run()).resolved).toBe(1);
    expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe(
      'EXPIRED',
    );
    expect(await db.outboxEvent.count({ where: { type: 'payment.expired' } })).toBe(1);
  });

  it('recovers a missing ID using the stored key and parameters inside the recovery window', async () => {
    const order = await fixture();
    const result = await pay(makeApp(), order).expect(201);
    const original = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
    await db.payment.update({ where: { id: original.id }, data: { stripeSessionId: null } });
    advance(10);
    expect((await run()).recovered).toBe(1);
    const recovered = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(recovered).toMatchObject({
      stripeSessionId: result.body.data.sessionId,
      stripeCreateKey: original.stripeCreateKey,
      sessionCreateHash: original.sessionCreateHash,
    });
    expect(recovered.sessionExpiresAt).toEqual(original.sessionExpiresAt);
    const requests = calls.filter((call) => call.method === 'POST');
    expect(requests).toHaveLength(2);
    expect(Object.fromEntries(new URLSearchParams(requests[1].body))).toEqual(
      Object.fromEntries(new URLSearchParams(requests[0].body)),
    );
  });

  it('marks a missing ID for review outside the window without calling either dependency', async () => {
    const order = await fixture();
    providerFailure = true;
    await pay(makeApp(), order).expect(503);
    advance(26);
    const count = calls.length;
    const offlineOrders = jest.fn<typeof fetch>(async () => {
      throw new Error('offline');
    });
    const result = await reconcilePayments({
      db,
      stripe,
      config,
      now: () => new Date(time),
      logger: logs,
      fetchImpl: offlineOrders,
    });
    expect(result.review).toBe(1);
    expect(offlineOrders).not.toHaveBeenCalled();
    expect(calls.length).toBe(count);
    expect(
      (await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).requiresReview,
    ).toBe(true);
    expect((await run()).checked).toBe(0);
  });

  it('leaves dependency failures retryable and quarantines a mismatched session', async () => {
    const order = await fixture();
    const result = await pay(makeApp(), order).expect(201);
    advance(16);
    providerFailure = true;
    expect((await run()).failed).toBe(1);
    expect((await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status).toBe(
      'CREATED',
    );
    providerFailure = false;
    const session = sessions.get(result.body.data.sessionId)!;
    session.status = 'complete';
    session.payment_status = 'paid';
    session.amount_total = 1;
    expect((await run()).failed).toBe(1);
    const payment = await db.payment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(payment).toMatchObject({
      status: 'CREATED',
      requiresReview: true,
      failureReason: 'STRIPE_SESSION_MISMATCH',
    });
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it('restores a missing session ID by client_reference_id/orderId even without paymentId metadata', async () => {
    const order = await fixture();
    const result = await pay(makeApp(), order).expect(201);
    const session = sessions.get(result.body.data.sessionId)!;
    session.metadata = { orderId: order.id, userId: order.userId };
    session.status = 'complete';
    session.payment_status = 'paid';
    await db.payment.update({
      where: { orderId: order.id },
      data: { stripeSessionId: null, requiresReview: true },
    });
    await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
    expect(await db.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({
      stripeSessionId: session.id,
      status: 'SUCCEEDED',
      requiresReview: false,
    });
  });
});

it('runs order creation, signed card attempt/success, durable Streams and saga through real service HTTP APIs', async () => {
  await db.outboxEvent.deleteMany();
  await db.processedWebhook.deleteMany();
  await db.payment.deleteMany();
  await orders.outboxEvent.deleteMany();
  await orders.processedEvent.deleteMany();
  await orders.consumerFailure.deleteMany();
  for (const type of [
    'payment.failed',
    'payment.succeeded',
    'payment.expired',
    'delivery.completed',
    'order.created',
  ])
    await redis.del(`events:${type}`);
  const userId = randomUUID(),
    mealPlanId = randomUUID();
  const start = new Date(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10));
  const orderApp = createOrdersApp({
    db: orders,
    config: {
      ...config,
      port: 3003,
      usersUrl: 'http://users.test',
      recommendationsUrl: 'http://recommendations.test',
    },
    fetchImpl: async (input) =>
      new URL(String(input)).pathname.endsWith('/validate-order')
        ? Response.json({
            data: {
              verifiedAt: new Date().toISOString(),
              profileVersion: 1,
              menuVersion: 1,
              evaluation: { feasible: true, totalCost: 35000 },
              plan: {
                id: mealPlanId,
                userId,
                status: 'ACCEPTED',
                weekStart: start.toISOString(),
                totalCostPln: 35000,
                days: Array.from({ length: 7 }, (_, day) => ({
                  dayOfWeek: day + 1,
                  date: new Date(start.getTime() + day * 86400000).toISOString(),
                  items: ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'].map(
                    (slot) => ({
                      slot,
                      mealId: randomUUID(),
                      mealName: 'Test end-to-end',
                      pricePln: 1000,
                      mealVersion: 1,
                    }),
                  ),
                })),
              },
            },
          })
        : Response.json({
            data: {
              id: randomUUID(),
              userId,
              street: 'Testowa 1',
              city: 'Warszawa',
              postalCode: '00-001',
              verificationStatus: 'VERIFIED',
            },
          }),
  });
  const created = await request(orderApp)
    .post('/api/v1/orders')
    .auth(token(userId), { type: 'bearer' })
    .set('Idempotency-Key', randomUUID())
    .send({ mealPlanId })
    .expect(201);
  const order = { id: created.body.data.id, userId };
  await publishOrderEvents(orders, redis);
  expect(await redis.xlen('events:order.created')).toBe(1);
  const paymentsServer = createServer(makeApp());
  const paymentsUrl = `http://127.0.0.1:${await listen(paymentsServer)}`;
  const pump = createSagaConsumer(
    orders,
    redis,
    { ...config, usersUrl: '', recommendationsUrl: '', paymentsUrl },
    'saga-integration',
    () => {},
  );
  try {
    const result = await pay(makeApp(), order).expect(201);
    const session = sessions.get(result.body.data.sessionId)!;
    await sendWebhook(
      webhook('payment_intent.payment_failed', {
        id: 'pi_test_saga',
        amount: 35000,
        currency: 'pln',
        metadata: session.metadata,
      }),
    ).expect(200);
    await publishPaymentEvents(db, redis);
    await pump();
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'PENDING_PAYMENT',
    );
    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = 'pi_test_saga';
    await sendWebhook(webhook('checkout.session.completed', session)).expect(200);
    await publishPaymentEvents(db, redis);
    await pump();
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'CONFIRMED',
    );
    const saved = await db.outboxEvent.findFirstOrThrow({ where: { type: 'payment.succeeded' } });
    const bus = new EventBus({ publisher: redis });
    await bus.publishStored(saved.payload);
    await pump();
    const envelope = saved.payload as Record<string, unknown>;
    await bus.publishStored({ ...envelope, eventId: randomUUID() });
    await pump();
    expect(
      await orders.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.confirmed' } }),
    ).toBe(1);
    expect(
      await orders.orderStatusHistory.count({ where: { orderId: order.id, to: 'CANCELLED' } }),
    ).toBe(0);
    expect(((await redis.xpending('events:payment.succeeded', SAGA_GROUP)) as unknown[])[0]).toBe(
      0,
    );
    // A poison message survives retries in PostgreSQL, is ACKed only after DEAD,
    // and cannot change the already confirmed order.
    const poisoned = { ...envelope, eventId: randomUUID(), producer: 'users-service' };
    await bus.publishStored(poisoned);
    for (let i = 0; i < 5; i++) {
      await orders.consumerFailure.updateMany({ data: { nextAttemptAt: null } });
      await pump();
    }
    expect(
      await orders.consumerFailure.findFirstOrThrow({ where: { eventId: poisoned.eventId } }),
    ).toMatchObject({ status: 'DEAD', attempts: 5 });
    expect(((await redis.xpending('events:payment.succeeded', SAGA_GROUP)) as unknown[])[0]).toBe(
      0,
    );
  } finally {
    await close(paymentsServer);
  }
});

it('confirms an order through reconciliation and Streams when its success webhook is lost', async () => {
  await db.outboxEvent.deleteMany();
  await db.processedWebhook.deleteMany();
  await db.payment.deleteMany();
  for (const type of [
    'payment.failed',
    'payment.succeeded',
    'payment.expired',
    'delivery.completed',
  ])
    await redis.del(`events:${type}`);
  const order = await fixture();
  const result = await pay(makeApp(), order).expect(201);
  const session = sessions.get(result.body.data.sessionId)!;
  session.status = 'complete';
  session.payment_status = 'paid';
  time = new Date(time.getTime() + 15 * 60000);
  expect(
    (await reconcilePayments({ db, stripe, config, now: () => new Date(time), logger: logs }))
      .resolved,
  ).toBe(1);
  await publishPaymentEvents(db, redis);
  const server = createServer(makeApp());
  const paymentsUrl = `http://127.0.0.1:${await listen(server)}`;
  try {
    const pump = createSagaConsumer(
      orders,
      redis,
      { ...config, usersUrl: '', recommendationsUrl: '', paymentsUrl },
      'saga-reconciled',
      () => {},
    );
    await pump();
    await pump();
    expect((await orders.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'CONFIRMED',
    );
    expect(
      await orders.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.confirmed' } }),
    ).toBe(1);
  } finally {
    await close(server);
  }
});
