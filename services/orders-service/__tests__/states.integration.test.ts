import { issueAccessToken } from '@nutriplan/common';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { cleanupPublishedOutbox } from '@nutriplan/common';
import { eventEnvelopeSchema, type OrderStatus } from '@nutriplan/contracts';
import { ordersDatabaseUrl } from '../../../scripts/orders-database.ts';
import { createOrdersDatabase } from '../src/database.ts';
import { createOrdersApp } from '../src/app.ts';
import { transition } from '../src/states.ts';
import { applySagaEvent } from '../src/saga.ts';
import { queueSubscriptionReminders } from '../src/subscriptions.ts';

const schema = `states_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(ordersDatabaseUrl(process.env, true));
url.searchParams.delete('schema');
const admin = new pg.Pool({ connectionString: url.toString() });
url.searchParams.set('schema', schema);
const db = createOrdersDatabase(url.toString());
const config = {
  port: 3003,
  databaseUrl: 'unused',
  redisUrl: 'unused',
  jwtSecret: 'state-secret-'.repeat(4),
  serviceToken: 'state-service-'.repeat(4),
  usersUrl: 'http://unused.test',
  recommendationsUrl: 'http://unused.test',
  allowedOrigins: [],
};
const app = createOrdersApp({ db, config });
const actorId = randomUUID();
const correlationId = randomUUID();
const adminCause = (expectedStatus: OrderStatus) => ({
  kind: 'admin' as const,
  actorId,
  expectedStatus,
});
const token = (id: string, role = 'CLIENT') =>
  issueAccessToken({ id: id, role: role }, config.jwtSecret);

beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const connection = await admin.connect();
  try {
    await connection.query(`SET search_path TO "${schema}"`);
    for (const migration of [
      '202611110001_orders',
      '202611110002_order_states',
      '202611110003_saga',
      '202611250001_discount_codes',
      '202611250002_checkout_cancellations',
      '202611260001_subscriptions',
      '202611260002_subscription_reminders',
      '202611260003_subscription_orders',
      '202611260004_renewal_payment_jobs',
    ])
      await connection.query(
        await readFile(
          new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url),
          'utf8',
        ),
      );
  } finally {
    connection.release();
  }
});

const weeklySubscription = (order: { id: string; userId: string }) =>
  db.subscription.create({
    data: {
      userId: order.userId,
      initialOrderId: order.id,
      paymentMandateId: randomUUID(),
      consentVersion: 'weekly-v1',
      maxTotalPln: 40000,
      nextWeekStart: new Date('2030-01-21'),
      nextRenewalAt: new Date('2030-01-18'),
    },
  });

it('lets only the owner pause and cancel a weekly subscription without altering the initial order', async () => {
  const order = await fixture('CONFIRMED');
  const subscription = await weeklySubscription(order);
  const path = `/api/v1/subscriptions/${subscription.id}`;
  const owner = { Authorization: `Bearer ${token(order.userId)}` };
  await request(app).get('/api/v1/subscriptions').expect(401);
  await request(app).get('/api/v1/subscriptions?limit=0').set(owner).expect(400);
  const list = await request(app).get('/api/v1/subscriptions').set(owner).expect(200);
  expect(list.body.data).toEqual([expect.objectContaining({ id: subscription.id })]);
  const otherList = await request(app)
    .get('/api/v1/subscriptions')
    .auth(token(randomUUID()), { type: 'bearer' })
    .expect(200);
  expect(otherList.body.data).toEqual([]);
  await request(app).post(`${path}/pause`).expect(401);
  await request(app).post(`${path}/pause`).set(owner).send({ status: 'ACTIVE' }).expect(400);
  await request(app)
    .post(`${path}/cancel`)
    .auth(token(randomUUID()), { type: 'bearer' })
    .expect(404);
  await request(app)
    .post(`${path}/cancel`)
    .auth(token(order.userId, 'ADMIN'), { type: 'bearer' })
    .expect(403);
  const paused = await request(app).post(`${path}/pause`).set(owner).expect(200);
  expect(paused.body.data).toMatchObject({
    status: 'PAUSED',
    frequency: 'WEEKLY',
    initialOrderId: order.id,
    cancelledAt: null,
  });
  expect(paused.body.data).not.toHaveProperty('paymentMandateId');
  const replay = await request(app).post(`${path}/pause`).set(owner).expect(200);
  expect(replay.body.data).toEqual(paused.body.data);
  const cancelled = await request(app).post(`${path}/cancel`).set(owner).expect(200);
  expect(cancelled.body.data).toMatchObject({
    status: 'CANCELLED',
    pausedAt: paused.body.data.pausedAt,
  });
  expect(cancelled.body.data.cancelledAt).toEqual(expect.any(String));
  await request(app).post(`${path}/cancel`).set(owner).expect(200, cancelled.body);
  await request(app).post(`${path}/pause`).set(owner).expect(409);
  expect(await db.order.findUnique({ where: { id: order.id } })).toMatchObject({
    status: 'CONFIRMED',
  });
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
});

it('queues one transactional reminder at 48 hours for an active subscription and verifies the source snapshot', async () => {
  const activeOrder = await fixture('CONFIRMED');
  const pausedOrder = await fixture('CONFIRMED');
  const [active, paused] = await Promise.all([
    weeklySubscription(activeOrder),
    weeklySubscription(pausedOrder),
  ]);
  const owner = token(pausedOrder.userId);
  await request(app)
    .post(`/api/v1/subscriptions/${paused.id}/pause`)
    .auth(owner, { type: 'bearer' })
    .expect(200);
  const path = `/internal/subscriptions/${active.id}`;
  await request(app).get(path).expect(403);
  const snapshot = await request(app)
    .get(path)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(snapshot.body.data).toEqual({
    id: active.id,
    userId: activeOrder.userId,
    status: 'ACTIVE',
    nextRenewalAt: '2030-01-18T00:00:00.000Z',
    nextWeekStart: '2030-01-21T00:00:00.000Z',
  });
  const eventType = 'subscription.renewal.reminder';
  const previous = await db.outboxEvent.findMany({
    where: { type: eventType },
    select: { id: true },
  });
  expect(await queueSubscriptionReminders(db, new Date('2030-01-15T23:59:59.999Z'))).toBe(0);
  const due = new Date('2030-01-16T00:00:00.000Z');
  const counts = await Promise.all([
    queueSubscriptionReminders(db, due),
    queueSubscriptionReminders(db, due),
  ]);
  expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(await queueSubscriptionReminders(db, due)).toBe(0);
  const events = await db.outboxEvent.findMany({
    where: { type: eventType, id: { notIn: previous.map(({ id }) => id) } },
  });
  expect(events.map(({ payload }) => payload)).toEqual([
    expect.objectContaining({
      occurredAt: due.toISOString(),
      payload: {
        subscriptionId: active.id,
        userId: activeOrder.userId,
        renewsAt: '2030-01-18T00:00:00.000Z',
        weekStart: '2030-01-21',
      },
    }),
  ]);
});
afterAll(async () => {
  await db.$disconnect();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});

async function fixture(
  status: OrderStatus = 'PENDING_PAYMENT',
  daysFromNow = 5,
  userId = randomUUID(),
) {
  const id = randomUUID();
  const start = new Date(new Date(Date.now() + daysFromNow * 86400000).toISOString().slice(0, 10));
  const order = await db.order.create({
    data: {
      id,
      userId,
      mealPlanId: randomUUID(),
      orderNumber: `TEST-${id}`,
      idempotencyKey: randomUUID(),
      requestHash: 'test',
      status,
      subtotalPln: 35000,
      totalPln: 35000,
      startDate: start,
      endDate: new Date(start.getTime() + 6 * 86400000),
      addressSnapshot: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
      offerSnapshot: {},
      checkoutStartedAt: new Date(),
      items: {
        create: Array.from({ length: 7 }, (_, day) =>
          ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'].map((slot) => ({
            deliveryDate: new Date(start.getTime() + day * 86400000),
            slot,
            mealId: randomUUID(),
            mealName: 'Testowy posiłek',
            unitPricePln: 1000,
          })),
        ).flat(),
      },
      history: { create: { to: status, reason: 'Fixture initial state' } },
    },
  });
  const eventId = randomUUID();
  await db.outboxEvent.create({
    data: {
      id: eventId,
      type: 'order.created',
      aggregateId: id,
      sequence: 1,
      payload: {
        eventId,
        type: 'order.created',
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId,
        producer: 'orders-service',
        payload: {
          orderId: id,
          mealPlanId: order.mealPlanId,
          userId: order.userId,
          amount: 35000,
          currency: 'PLN',
        },
      },
    },
  });
  return order;
}
function payment(orderId: string, type = 'payment.succeeded') {
  return {
    eventId: randomUUID(),
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    producer: 'payments-service',
    payload: {
      orderId,
      paymentId: randomUUID(),
      sessionId: `cs_test_${randomUUID()}`,
      amount: 35000,
      currency: 'PLN',
      paidAt: new Date().toISOString(),
      expiredAt: new Date().toISOString(),
    },
  };
}

it('covers every MVP legal transition and preserves ordered history and transactional events', async () => {
  const order = await fixture();
  const proof = payment(order.id);
  await transition(
    db,
    order.id,
    'PAID',
    'Płatność potwierdzona',
    { kind: 'payment', event: proof },
    correlationId,
  );
  await transition(
    db,
    order.id,
    'CONFIRMED',
    'Termin realizacji poprawny',
    { kind: 'payment', event: proof },
    correlationId,
  );
  await transition(
    db,
    order.id,
    'IN_PREPARATION',
    'Rozpoczęto przygotowanie',
    adminCause('CONFIRMED'),
    correlationId,
  );
  await transition(
    db,
    order.id,
    'OUT_FOR_DELIVERY',
    'Przekazano do dostaw',
    adminCause('IN_PREPARATION'),
    correlationId,
  );
  await expect(
    transition(
      db,
      order.id,
      'DELIVERED',
      'Wszystkie dostawy',
      { kind: 'deliveries' },
      correlationId,
    ),
  ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  const receipts = Array.from({ length: 7 }, (_, day) => ({
    orderId: order.id,
    deliveryId: randomUUID(),
    deliveryDate: new Date(order.startDate.getTime() + day * 86400000),
    deliveredAt: new Date(),
  }));
  await db.completedDelivery.createMany({ data: receipts.slice(0, 6) });
  await expect(
    transition(
      db,
      order.id,
      'DELIVERED',
      'Jeszcze niepełny tydzień',
      { kind: 'deliveries' },
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  const wrong = await db.completedDelivery.create({
    data: { ...receipts[6], deliveryDate: new Date(order.startDate.getTime() + 8 * 86400000) },
  });
  await expect(
    transition(
      db,
      order.id,
      'DELIVERED',
      'Obcy dzień nie wystarczy',
      { kind: 'deliveries' },
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  await db.completedDelivery.delete({ where: { deliveryId: wrong.deliveryId } });
  await db.completedDelivery.create({ data: receipts[6] });
  await transition(
    db,
    order.id,
    'DELIVERED',
    'Potwierdzono siedem dni',
    { kind: 'deliveries' },
    correlationId,
  );
  const history = await db.orderStatusHistory.findMany({
    where: { orderId: order.id },
    orderBy: { sequence: 'asc' },
  });
  expect(history.map(({ from, to, sequence }) => [from, to, sequence])).toEqual([
    [null, 'PENDING_PAYMENT', 1],
    ['PENDING_PAYMENT', 'PAID', 2],
    ['PAID', 'CONFIRMED', 3],
    ['CONFIRMED', 'IN_PREPARATION', 4],
    ['IN_PREPARATION', 'OUT_FOR_DELIVERY', 5],
    ['OUT_FOR_DELIVERY', 'DELIVERED', 6],
  ]);
  expect(history[1].sourceEventId).toBe(proof.eventId);
  expect(history[3].actorId).toBe(actorId);
  expect(history.every((entry) => entry.reason && entry.createdAt instanceof Date)).toBe(true);
  const events = await db.outboxEvent.findMany({
    where: { aggregateId: order.id },
    orderBy: { sequence: 'asc' },
  });
  expect(events.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(eventEnvelopeSchema.parse(events[2].payload).payload.deliveryDates).toHaveLength(7);
  expect(events[2].type).toBe('order.confirmed');
  expect(events.every((event) => event.status === 'PENDING')).toBe(true);
  const expired = await fixture();
  await transition(
    db,
    expired.id,
    'CANCELLED',
    'Sesja wygasła',
    { kind: 'payment', event: payment(expired.id, 'payment.expired') },
    correlationId,
  );
  expect(
    (await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: expired.id, sequence: 2 } }))
      .type,
  ).toBe('order.cancelled');
});

it('rejects backwards, skipped, repeated and extension-only transitions without audit side effects', async () => {
  const cases: [OrderStatus, OrderStatus][] = [
    ['PENDING_PAYMENT', 'CONFIRMED'],
    ['PENDING_PAYMENT', 'DELIVERED'],
    ['PAID', 'PENDING_PAYMENT'],
    ['PAID', 'CANCELLED'],
    ['CONFIRMED', 'CANCELLED'],
    ['CONFIRMED', 'OUT_FOR_DELIVERY'],
    ['IN_PREPARATION', 'CONFIRMED'],
    ['OUT_FOR_DELIVERY', 'IN_PREPARATION'],
    ['DELIVERED', 'PENDING_PAYMENT'],
    ['CANCELLED', 'PAID'],
    ['CANCELLED', 'REFUNDED'],
    ['REFUNDED', 'CONFIRMED'],
    ['CONFIRMED', 'CONFIRMED'],
  ];
  for (const [from, to] of cases) {
    const order = await fixture(from);
    await expect(
      transition(db, order.id, to, 'Niedozwolona próba', adminCause(from), correlationId),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_STATE_TRANSITION' });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(from);
    expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { aggregateId: order.id } })).toBe(1);
  }
});

it('requires matching payment proof and does not cancel from a failed attempt or local timeout', async () => {
  const order = await fixture();
  const valid = payment(order.id);
  for (const event of [
    payment(order.id, 'payment.failed'),
    { ...valid, producer: 'untrusted' },
    { ...valid, version: 2 },
    payment(randomUUID()),
    { ...valid, payload: { ...valid.payload, amount: 1 } },
  ]) {
    await expect(
      transition(db, order.id, 'PAID', 'Próba', { kind: 'payment', event }, correlationId),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  }
  await expect(
    transition(
      db,
      order.id,
      'CANCELLED',
      'Lokalny timeout',
      adminCause('PENDING_PAYMENT'),
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    transition(
      db,
      order.id,
      'CANCELLED',
      'Nieudana próba',
      { kind: 'payment', event: payment(order.id, 'payment.failed') },
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  const late = await fixture('PENDING_PAYMENT', -3);
  const lateProof = payment(late.id);
  await transition(
    db,
    late.id,
    'PAID',
    'Późna zapłata',
    { kind: 'payment', event: lateProof },
    correlationId,
  );
  await expect(
    transition(
      db,
      late.id,
      'CONFIRMED',
      'Nie twórz dostawy w przeszłości',
      { kind: 'payment', event: lateProof },
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect((await db.order.findUniqueOrThrow({ where: { id: late.id } })).status).toBe('PAID');
});

it('enforces distinct delivery identifiers and days', async () => {
  const order = await fixture('OUT_FOR_DELIVERY');
  const receipt = {
    deliveryId: randomUUID(),
    orderId: order.id,
    deliveryDate: order.startDate,
    deliveredAt: new Date(),
  };
  await db.completedDelivery.create({ data: receipt });
  await expect(
    db.completedDelivery.create({ data: { ...receipt, deliveryDate: order.endDate } }),
  ).rejects.toMatchObject({ code: 'P2002' });
  await expect(
    db.completedDelivery.create({ data: { ...receipt, deliveryId: randomUUID() } }),
  ).rejects.toMatchObject({ code: 'P2002' });
  expect(await db.completedDelivery.count({ where: { orderId: order.id } })).toBe(1);
  await expect(
    transition(
      db,
      order.id,
      'DELIVERED',
      'Ręczna próba',
      adminCause('OUT_FOR_DELIVERY'),
      correlationId,
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
});

it('allows a single concurrent administrator transition and rejects a stale form', async () => {
  const order = await fixture('CONFIRMED');
  const responses = await Promise.all(
    Array.from({ length: 2 }, () =>
      request(app)
        .patch(`/api/v1/admin/orders/${order.id}/status`)
        .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
        .send({
          status: 'IN_PREPARATION',
          expectedStatus: 'CONFIRMED',
          reason: '  Zlecono przygotowanie  ',
        }),
    ),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(
    responses.find((response) => response.status === 200)?.body.data.allowedNextStatuses,
  ).toEqual(['OUT_FOR_DELIVERY']);
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(2);
  expect(await db.outboxEvent.count({ where: { aggregateId: order.id } })).toBe(2);
  expect(
    await db.orderStatusHistory.findFirstOrThrow({ where: { orderId: order.id, sequence: 2 } }),
  ).toMatchObject({
    reason: 'Zlecono przygotowanie',
    actorId,
    from: 'CONFIRMED',
    to: 'IN_PREPARATION',
  });
  await request(app)
    .patch(`/api/v1/admin/orders/${order.id}/status`)
    .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
    .send({ status: 'OUT_FOR_DELIVERY', expectedStatus: 'CONFIRMED', reason: 'Stary formularz' })
    .expect(409);
});

it('lists, filters and groups orders for admins using inclusive UTC days without address snapshots', async () => {
  const userId = randomUUID();
  const [first, second, otherStatus, outside] = await Promise.all([
    fixture('CONFIRMED', 5, userId),
    fixture('CONFIRMED', 5, userId),
    fixture('PENDING_PAYMENT', 5, userId),
    fixture('CONFIRMED', 5, userId),
  ]);
  const created = [
    [first.id, '2026-11-20T00:00:00.000Z'],
    [second.id, '2026-11-20T23:59:59.999Z'],
    [otherStatus.id, '2026-11-20T12:00:00.000Z'],
    [outside.id, '2026-11-21T00:00:00.000Z'],
  ];
  await Promise.all(
    created.map(([id, at]) =>
      db.order.update({ where: { id }, data: { createdAt: new Date(at) } }),
    ),
  );
  const base = '/api/v1/admin/orders';
  const query = { userId: userId.toUpperCase(), from: '2026-11-20', to: '2026-11-20' };
  const access = token(actorId, 'ADMIN');
  for (const path of [base, `${base}/stats`]) {
    await request(app).get(path).expect(401);
    await request(app).get(path).auth(token(userId), { type: 'bearer' }).expect(403);
    await request(app)
      .get(path)
      .auth(access, { type: 'bearer' })
      .query({ unexpected: 1 })
      .expect(400);
  }
  await request(app)
    .get(`${base}/stats`)
    .auth(access, { type: 'bearer' })
    .query({ from: '2026-01-01', to: '2026-12-31' })
    .expect(400);
  const page = await request(app)
    .get(base)
    .auth(access, { type: 'bearer' })
    .query({ ...query, status: 'CONFIRMED', page: 1, limit: 1 })
    .expect(200);
  expect(page.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
  expect(page.body.data[0]).toMatchObject({ id: second.id, userId });
  expect(page.body.data[0]).not.toHaveProperty('addressSnapshot');
  expect(page.body.data[0]).not.toHaveProperty('offerSnapshot');
  const stats = await request(app)
    .get(`${base}/stats`)
    .auth(access, { type: 'bearer' })
    .query(query)
    .expect(200);
  expect(stats.body).toEqual({
    data: [
      { date: '2026-11-20', status: 'PENDING_PAYMENT', count: 1, totalPln: 35000 },
      { date: '2026-11-20', status: 'CONFIRMED', count: 2, totalPln: 70000 },
    ],
    meta: { from: '2026-11-20', to: '2026-11-20' },
  });
});

it('protects history ownership and administrator API and validates strict request input', async () => {
  const order = await fixture('CONFIRMED');
  const path = `/api/v1/admin/orders/${order.id}/status`;
  await request(app).get('/internal/outbox/metrics').expect(403);
  const metrics = await request(app)
    .get('/internal/outbox/metrics')
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(metrics.body.data.pending).toBeGreaterThan(0);
  expect(metrics.body.data.dead).toBe(0);
  const change = { status: 'IN_PREPARATION', expectedStatus: 'CONFIRMED', reason: 'Powód' };
  await request(app).patch(path).send(change).expect(401);
  await request(app)
    .patch(path)
    .auth(token(order.userId), { type: 'bearer' })
    .send(change)
    .expect(403);
  await request(app)
    .patch(path)
    .auth(token(actorId, 'COURIER'), { type: 'bearer' })
    .send(change)
    .expect(403);
  for (const invalid of [
    { ...change, reason: '  ' },
    { ...change, cause: 'payment' },
    { ...change, expectedStatus: undefined },
    { ...change, status: 'UNKNOWN' },
  ])
    await request(app)
      .patch(path)
      .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
      .send(invalid)
      .expect(400);
  for (const status of ['PAID', 'CANCELLED', 'DELIVERED'])
    await request(app)
      .patch(path)
      .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
      .send({ ...change, status })
      .expect(409);
  const history = `/api/v1/orders/${order.id}/history`;
  await request(app).get(history).expect(401);
  for (const role of ['CLIENT', 'COURIER'])
    await request(app).get(history).auth(token(randomUUID(), role), { type: 'bearer' }).expect(403);
  const own = await request(app)
    .get(history)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(200);
  expect(own.body.meta.allowedNextStatuses).toEqual([]);
  const adminView = await request(app)
    .get(history)
    .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
    .expect(200);
  expect(adminView.body.meta.allowedNextStatuses).toEqual(['IN_PREPARATION']);
  await request(app)
    .get(`/api/v1/orders/${randomUUID()}/history`)
    .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
    .expect(404);
});

it('keeps a monotonically increasing event sequence after outbox retention removes prior events', async () => {
  const order = await fixture('CONFIRMED');
  await transition(
    db,
    order.id,
    'IN_PREPARATION',
    'Kuchnia',
    adminCause('CONFIRMED'),
    correlationId,
  );
  await db.outboxEvent.updateMany({
    where: { aggregateId: order.id },
    data: { status: 'PUBLISHED', publishedAt: new Date(Date.now() - 31 * 86400000) },
  });
  await cleanupPublishedOutbox(db);
  expect(await db.outboxEvent.count({ where: { aggregateId: order.id } })).toBe(0);
  await transition(
    db,
    order.id,
    'OUT_FOR_DELIVERY',
    'Kurier',
    adminCause('IN_PREPARATION'),
    correlationId,
  );
  expect(
    (await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: order.id } })).sequence,
  ).toBe(3);
});

it('lists only the authenticated user orders with pagination and status filtering', async () => {
  const userId = randomUUID();
  const mine = [
    await fixture('PENDING_PAYMENT', 5, userId),
    await fixture('PAID', 5, userId),
    await fixture('CONFIRMED', 5, userId),
  ];
  const other = await fixture();
  await request(app).get('/api/v1/orders').expect(401);
  const first = await request(app)
    .get('/api/v1/orders?page=1&limit=2')
    .auth(token(userId), { type: 'bearer' })
    .expect(200);
  const second = await request(app)
    .get('/api/v1/orders?page=2&limit=2')
    .auth(token(userId), { type: 'bearer' })
    .expect(200);
  expect(first.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
  expect(second.body.data).toHaveLength(1);
  const ids = [...first.body.data, ...second.body.data].map((order: { id: string }) => order.id);
  expect(new Set(ids)).toEqual(new Set(mine.map((order) => order.id)));
  expect(ids).not.toContain(other.id);
  expect(first.body.data[0]).not.toHaveProperty('addressSnapshot');
  const filtered = await request(app)
    .get('/api/v1/orders?status=PAID')
    .auth(token(userId), { type: 'bearer' })
    .expect(200);
  expect(filtered.body.data.map((order: { id: string }) => order.id)).toEqual([mine[1].id]);
  expect(filtered.body.meta.total).toBe(1);
  const adminOwn = await request(app)
    .get('/api/v1/orders')
    .auth(token(userId, 'ADMIN'), { type: 'bearer' })
    .expect(200);
  expect(adminOwn.body.meta.total).toBe(3);
});

it('validates list input and returns a useful empty collection instead of exposing other users', async () => {
  const access = token(randomUUID());
  for (const query of [
    'page=0',
    'limit=101',
    'status=UNKNOWN',
    `userId=${randomUUID()}`,
    'page=1&page=2',
  ])
    await request(app).get(`/api/v1/orders?${query}`).auth(access, { type: 'bearer' }).expect(400);
  const empty = await request(app)
    .get('/api/v1/orders')
    .auth(access, { type: 'bearer' })
    .expect(200);
  expect(empty.body).toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });
});

it('returns frozen order details grouped into seven delivery days and enforces ownership', async () => {
  const order = await fixture();
  const path = `/api/v1/orders/${order.id}`;
  await request(app).get(path).expect(401);
  for (const role of ['CLIENT', 'COURIER'])
    await request(app).get(path).auth(token(randomUUID(), role), { type: 'bearer' }).expect(403);
  const detail = await request(app)
    .get(`/api/v1/orders/${order.id.toUpperCase()}`)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(200);
  expect(detail.body.data.days).toHaveLength(7);
  expect(detail.body.data.days[0].items.map((item: { slot: string }) => item.slot)).toEqual([
    'BREAKFAST',
    'SECOND_BREAKFAST',
    'LUNCH',
    'SNACK',
    'DINNER',
  ]);
  expect(
    detail.body.data.days.every(
      (day: { items: unknown[]; totalPln: number }) =>
        day.items.length === 5 && day.totalPln === 5000,
    ),
  ).toBe(true);
  expect(detail.body.data.totalPln).toBe(35000);
  expect(detail.body.data.addressSnapshot.street).toBe('Testowa 1');
  for (const internal of ['idempotencyKey', 'requestHash', 'offerSnapshot'])
    expect(detail.body.data).not.toHaveProperty(internal);
  await request(app)
    .get('/api/v1/orders/not-a-uuid')
    .auth(token(order.userId), { type: 'bearer' })
    .expect(400);
  await request(app)
    .get(`/api/v1/orders/${randomUUID()}`)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(404);
});

it('exposes the authoritative internal order snapshot only to services', async () => {
  const order = await fixture();
  const path = `/internal/orders/${order.id}`;
  await request(app).get(path).auth(token(order.userId), { type: 'bearer' }).expect(403);
  await request(app).get(path).set('X-Service-Token', 'incorrect').expect(403);
  const response = await request(app)
    .get(path)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(response.body.data).toMatchObject({
    id: order.id,
    userId: order.userId,
    totalPln: 35000,
    currency: 'PLN',
    status: 'PENDING_PAYMENT',
  });
  expect(response.body.data.items).toHaveLength(35);
  await request(app)
    .get(`/internal/orders/${randomUUID()}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(404);
});

it('does not change status from a checkout redirect query and provides no manual cancellation endpoint', async () => {
  const order = await fixture();
  const path = `/api/v1/orders/${order.id}`;
  for (const checkout of ['success', 'cancelled']) {
    const response = await request(app)
      .get(`${path}?checkout=${checkout}&status=PAID`)
      .auth(token(order.userId), { type: 'bearer' })
      .expect(200);
    expect(response.body.data.status).toBe('PENDING_PAYMENT');
  }
  await request(app)
    .post(`${path}/cancel`)
    .auth(token(order.userId), { type: 'bearer' })
    .expect(404);
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
});

it('rolls back both status and history when event persistence fails', async () => {
  const order = await fixture('CONFIRMED');
  await admin.query(
    `ALTER TABLE "${schema}"."OutboxEvent" ADD CONSTRAINT fail_status CHECK (type <> 'order.status.changed') NOT VALID`,
  );
  try {
    await expect(
      transition(
        db,
        order.id,
        'IN_PREPARATION',
        'Rollback',
        adminCause('CONFIRMED'),
        correlationId,
      ),
    ).rejects.toThrow();
  } finally {
    await admin.query(`ALTER TABLE "${schema}"."OutboxEvent" DROP CONSTRAINT fail_status`);
  }
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
  expect(await db.outboxEvent.count({ where: { aggregateId: order.id } })).toBe(1);
});

function sagaProof(order: { id: string; userId: string }, type = 'payment.succeeded') {
  const event = payment(order.id, type);
  return { ...event, payload: { ...event.payload, userId: order.userId } };
}
function statusFetch(event: ReturnType<typeof sagaProof>, status = 'SUCCEEDED'): typeof fetch {
  return async (_url, init) => {
    expect(new Headers(init?.headers).get('X-Service-Token')).toBe(config.serviceToken);
    return Response.json({
      data: {
        id: event.payload.paymentId,
        orderId: event.payload.orderId,
        userId: event.payload.userId,
        stripeSessionId: event.payload.sessionId,
        amountPln: event.payload.amount,
        currency: event.payload.currency,
        status,
      },
    });
  };
}

it('saga commits PAID, CONFIRMED, two histories and events once under concurrent duplicate delivery', async () => {
  const order = await fixture();
  const event = sagaProof(order);
  await Promise.all(
    [1, 2, 3].map(() => applySagaEvent(db, config, event, { fetchImpl: statusFetch(event) })),
  );
  await applySagaEvent(
    db,
    config,
    { ...event, eventId: randomUUID() },
    { fetchImpl: statusFetch(event) },
  );
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
  const history = await db.orderStatusHistory.findMany({
    where: { orderId: order.id },
    orderBy: { sequence: 'asc' },
  });
  expect(history.map((h) => h.to)).toEqual(['PENDING_PAYMENT', 'PAID', 'CONFIRMED']);
  expect(history[1].sourceEventId).toBe(event.eventId);
  expect(
    await db.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.confirmed' } }),
  ).toBe(1);
});

it('saga does not cancel failed attempts or stale expiration delivered before/after success', async () => {
  const order = await fixture();
  const proof = sagaProof(order);
  const failed = { ...proof, eventId: randomUUID(), type: 'payment.failed' };
  await applySagaEvent(db, config, failed, { fetchImpl: statusFetch(proof, 'CREATED') });
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
  const expired = { ...proof, eventId: randomUUID(), type: 'payment.expired' };
  await applySagaEvent(db, config, expired, { fetchImpl: statusFetch(proof) });
  await applySagaEvent(db, config, proof, { fetchImpl: statusFetch(proof) });
  await applySagaEvent(
    db,
    config,
    { ...expired, eventId: randomUUID() },
    { fetchImpl: statusFetch(proof) },
  );
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id, to: 'CANCELLED' } })).toBe(
    0,
  );
});

it('saga cancels only an authoritative expired payment and preserves the consumed plan', async () => {
  const order = await fixture();
  const event = sagaProof(order, 'payment.expired');
  await applySagaEvent(db, config, event, { fetchImpl: statusFetch(event, 'EXPIRED') });
  await applySagaEvent(db, config, event, { fetchImpl: statusFetch(event, 'EXPIRED') });
  expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
    status: 'CANCELLED',
    mealPlanId: order.mealPlanId,
  });
  expect(
    await db.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.cancelled' } }),
  ).toBe(1);
});

it('saga accepts late actual success and leaves a past fulfilment date PAID for manual review', async () => {
  const order = await fixture('PENDING_PAYMENT', -1);
  const event = sagaProof(order);
  event.occurredAt = new Date(Date.now() - 2 * 3600000).toISOString();
  await applySagaEvent(db, config, event, { fetchImpl: statusFetch(event) });
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');
  const history = await db.orderStatusHistory.findMany({
    where: { orderId: order.id },
    orderBy: { sequence: 'asc' },
  });
  expect(history.map((h) => h.to)).toEqual(['PENDING_PAYMENT', 'PAID']);
  expect(history[1].reason).toContain('ręczna weryfikacja');
  expect(
    await db.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.confirmed' } }),
  ).toBe(0);
});

it('saga leaves a receipt uncommitted on dependency, identity or transactional outbox failure', async () => {
  const order = await fixture();
  const event = sagaProof(order);
  await expect(
    applySagaEvent(db, config, event, {
      fetchImpl: async () => {
        throw new Error('offline');
      },
    }),
  ).rejects.toThrow();
  await expect(
    applySagaEvent(
      db,
      config,
      { ...event, producer: 'users-service' },
      { fetchImpl: statusFetch(event) },
    ),
  ).rejects.toThrow();
  await expect(
    applySagaEvent(
      db,
      config,
      { ...event, payload: { ...event.payload, amount: 1 } },
      { fetchImpl: statusFetch(event) },
    ),
  ).rejects.toThrow();
  await admin.query(
    `ALTER TABLE "${schema}"."OutboxEvent" ADD CONSTRAINT fail_saga CHECK (type <> 'order.confirmed') NOT VALID`,
  );
  try {
    await expect(
      applySagaEvent(db, config, event, { fetchImpl: statusFetch(event) }),
    ).rejects.toThrow();
  } finally {
    await admin.query(`ALTER TABLE "${schema}"."OutboxEvent" DROP CONSTRAINT fail_saga`);
  }
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'PENDING_PAYMENT',
  );
  expect(await db.processedEvent.findUnique({ where: { eventId: event.eventId } })).toBeNull();
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
  await applySagaEvent(db, config, event, { fetchImpl: statusFetch(event) });
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
});

it('saga deduplicates delivery IDs and days and completes only all seven actual days', async () => {
  const order = await fixture('OUT_FOR_DELIVERY', -6);
  const deliveryEvent = (day: number) => ({
    eventId: randomUUID(),
    type: 'delivery.completed',
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    producer: 'delivery-service',
    payload: {
      orderId: order.id,
      deliveryId: randomUUID(),
      deliveryDate: new Date(order.startDate.getTime() + day * 86400000).toISOString().slice(0, 10),
      deliveredAt: new Date().toISOString(),
    },
  });
  const first = deliveryEvent(0);
  await applySagaEvent(db, config, first);
  await applySagaEvent(db, config, first);
  await applySagaEvent(db, config, { ...first, eventId: randomUUID() });
  await applySagaEvent(db, config, deliveryEvent(0));
  expect(await db.completedDelivery.count({ where: { orderId: order.id } })).toBe(1);
  await expect(
    applySagaEvent(db, config, {
      ...deliveryEvent(1),
      payload: { ...first.payload, deliveryDate: deliveryEvent(1).payload.deliveryDate },
    }),
  ).rejects.toThrow();
  for (let day = 1; day < 6; day++) await applySagaEvent(db, config, deliveryEvent(day));
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
    'OUT_FOR_DELIVERY',
  );
  const last = deliveryEvent(6);
  await applySagaEvent(db, config, last);
  await applySagaEvent(db, config, { ...last, eventId: randomUUID() });
  expect(await db.completedDelivery.count({ where: { orderId: order.id } })).toBe(7);
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('DELIVERED');
  const history = await db.orderStatusHistory.findFirstOrThrow({
    where: { orderId: order.id, to: 'DELIVERED' },
  });
  expect(history.sourceEventId).toBe(last.eventId);
});
