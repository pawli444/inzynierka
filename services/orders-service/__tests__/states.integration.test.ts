import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { cleanupPublishedOutbox } from '@nutriplan/common';
import { eventEnvelopeSchema, type OrderStatus } from '@nutriplan/contracts';
import { ordersDatabaseUrl } from '../../../scripts/orders-database.ts';
import { createOrdersDatabase } from '../src/database.ts';
import { createOrdersApp } from '../src/app.ts';
import { transition } from '../src/states.ts';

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
  jwt.sign({ role }, config.jwtSecret, { subject: id });

beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const connection = await admin.connect();
  try {
    await connection.query(`SET search_path TO "${schema}"`);
    for (const migration of ['202611110001_orders', '202611110002_order_states'])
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
  expect(await db.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(2);
  expect(await db.outboxEvent.count({ where: { aggregateId: order.id } })).toBe(2);
  expect(
    (await db.orderStatusHistory.findFirstOrThrow({ where: { orderId: order.id, sequence: 2 } }))
      .reason,
  ).toBe('Zlecono przygotowanie');
  await request(app)
    .patch(`/api/v1/admin/orders/${order.id}/status`)
    .auth(token(actorId, 'ADMIN'), { type: 'bearer' })
    .send({ status: 'OUT_FOR_DELIVERY', expectedStatus: 'CONFIRMED', reason: 'Stary formularz' })
    .expect(409);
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
  await request(app).get(history).auth(token(randomUUID()), { type: 'bearer' }).expect(403);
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
  await request(app).get(path).auth(token(randomUUID()), { type: 'bearer' }).expect(403);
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
