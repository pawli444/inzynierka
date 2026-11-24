import { issueAccessToken } from '@nutriplan/common';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { createRedisClient } from '@nutriplan/common';
import { eventEnvelopeSchema, orderCreatedPayloadSchema } from '@nutriplan/contracts';
import { ordersDatabaseUrl } from '../../../scripts/orders-database.ts';
import { createOrdersDatabase } from '../src/database.ts';
import { createOrdersApp } from '../src/app.ts';
import { publishOrderEvents } from '../src/outbox.ts';
import { transition } from '../src/states.ts';
import { assertDeliveryLeadTime } from '../src/checkout.ts';
import { createRecommendationsDatabase } from '../../recommendations-service/src/database.ts';
import { createRecommendationsApp } from '../../recommendations-service/src/app.ts';
import {
  saveGeneratedPlan,
  type SavePlanInput,
} from '../../recommendations-service/src/plans/repository.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../../recommendations-service/src/evaluation/config.ts';
import { MEAL_SLOTS } from '../../recommendations-service/src/domain/types.ts';
import { createOrderProjector } from '../../recommendations-service/src/plans/order-projection.ts';

const schema = `checkout_test_${randomUUID().replaceAll('-', '')}`;
const recoSchema = `${schema}_reco`;
const base = new URL(ordersDatabaseUrl(process.env, true));
base.searchParams.delete('schema');
const admin = new pg.Pool({ connectionString: base.toString() });
base.searchParams.set('schema', schema);
const db = createOrdersDatabase(base.toString());
base.searchParams.set('schema', recoSchema);
const recoDb = createRecommendationsDatabase(base.toString());
const redis = createRedisClient(
  `redis://:${process.env.TEST_REDIS_PASSWORD ?? 'test-only-password'}@127.0.0.1:${process.env.TEST_REDIS_PORT ?? '6380'}/2`,
);
const config = {
  port: 3003,
  databaseUrl: 'unused',
  redisUrl: 'unused',
  jwtSecret: 'checkout-secret-'.repeat(4),
  serviceToken: 'checkout-service-'.repeat(4),
  usersUrl: 'http://users.test',
  recommendationsUrl: 'http://recommendations.test',
  allowedOrigins: [],
};

beforeAll(async () => {
  for (const name of [schema, recoSchema]) await admin.query(`CREATE SCHEMA "${name}"`);
  const connection = await admin.connect();
  try {
    await connection.query(`SET search_path TO "${schema}"`);
    await connection.query(
      await readFile(
        new URL('../prisma/migrations/202611110001_orders/migration.sql', import.meta.url),
        'utf8',
      ),
    );
    await connection.query(
      await readFile(
        new URL('../prisma/migrations/202611110002_order_states/migration.sql', import.meta.url),
        'utf8',
      ),
    );
    await connection.query(`SET search_path TO "${recoSchema}"`);
    for (const migration of [
      '202611110001_meal_plans',
      '202611110003_plan_projection',
      '202611110004_consumer_failures',
    ])
      await connection.query(
        await readFile(
          new URL(
            `../../recommendations-service/prisma/migrations/${migration}/migration.sql`,
            import.meta.url,
          ),
          'utf8',
        ),
      );
  } finally {
    connection.release();
  }
});
afterAll(async () => {
  await Promise.all([redis.quit(), db.$disconnect(), recoDb.$disconnect()]);
  for (const name of [schema, recoSchema]) await admin.query(`DROP SCHEMA "${name}" CASCADE`);
  await admin.end();
});

type MutableOffer = {
  data: { plan: { totalCostPln: number; days: { date: string; items: { slot: string }[] }[] } };
};

async function fixture({
  startOffset = 5,
  accepted = true,
  offerTransform,
}: {
  startOffset?: number;
  accepted?: boolean;
  offerTransform?: (value: MutableOffer) => void;
} = {}) {
  const userId = randomUUID();
  const date = new Date(Date.now() + startOffset * 86400000).toISOString().slice(0, 10);
  const data: SavePlanInput = {
    userId,
    weekStart: date,
    profileVersion: 1,
    menuVersion: 1,
    configurationId: 'checkout-test',
    poolSeed: 'checkout-test',
    algorithm: 'GREEDY',
    solveTimeMs: 1,
    rules: structuredClone(DEFAULT_OPTIMIZER_RULES),
    profile: {
      targetCalories: 2000,
      targetProteinG: 100,
      targetCarbsG: 250,
      targetFatG: 50,
      weeklyBudgetPln: 70000,
      excludedAllergens: [],
    },
    candidate: {
      days: Array.from({ length: 7 }, (_, index) => ({
        day: index + 1,
        items: MEAL_SLOTS.map((slot) => ({
          slot,
          meal: {
            id: randomUUID(),
            category: slot,
            name: 'Zapisany posiłek',
            pricePln: 1000,
            calories: 400,
            proteinG: 20,
            carbsG: 50,
            fatG: 10,
            allergenCodes: [],
            version: 1,
          },
        })),
      })),
    },
  };
  const saved = await saveGeneratedPlan(recoDb, data);
  if (accepted)
    await recoDb.mealPlan.update({
      where: { id: saved.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
  const address = {
    id: randomUUID(),
    userId,
    street: 'Testowa 1',
    city: 'Warszawa',
    postalCode: '00-001',
    latitude: '52.230000',
    longitude: '21.000000',
    verificationStatus: 'VERIFIED',
  };
  const state = {
    offline: false,
    missingAddress: false,
    addressOffline: false,
    calls: 0,
    price: 1000,
  };
  const sources = (async (resource: string | URL | Request) => {
    const url = new URL(String(resource));
    if (url.host === 'users.test')
      return Response.json({
        data: { ...data.profile, profileVersion: 1, mealsPerDay: 5, restrictions: [] },
      });
    if (url.pathname.endsWith('/version')) return Response.json({ menuVersion: 1 });
    return Response.json({
      menuVersion: 1,
      meals: data.candidate.days.flatMap((day) =>
        day.items.map(({ meal }) => ({
          ...meal,
          pricePln: state.price,
          allergens: [],
          dietTags: [],
          ingredients: [],
          isAvailable: true,
        })),
      ),
    });
  }) as typeof fetch;
  const recoApp = createRecommendationsApp({
    db: recoDb,
    redis,
    config: { ...config, port: 3004, menuUrl: 'http://menu.test' },
    fetchImpl: sources,
  });
  const fetchImpl = (async (resource: string | URL | Request, options?: RequestInit) => {
    state.calls++;
    if (state.offline) throw new Error('Dependencies offline');
    const url = new URL(String(resource));
    if (url.host === 'users.test') {
      if (state.addressOffline) throw new Error('Users offline');
      return Response.json({ data: address }, { status: state.missingAddress ? 404 : 200 });
    }
    const response = await request(recoApp)
      .post(url.pathname)
      .set('X-Service-Token', config.serviceToken)
      .send(JSON.parse(String(options?.body)));
    offerTransform?.(response.body);
    return Response.json(response.body, { status: response.status });
  }) as typeof fetch;
  const app = createOrdersApp({ db, config, fetchImpl });
  const token = issueAccessToken({ id: userId, role: 'CLIENT' }, config.jwtSecret);
  const submit = (key = randomUUID(), payload: object = { mealPlanId: saved.id }, access = token) =>
    request(app)
      .post('/api/v1/orders')
      .auth(access, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send(payload);
  return { app, token, userId, plan: saved, address, state, submit };
}

it('creates a full verified order with frozen prices/address, history and transactional event, then projects ORDERED', async () => {
  const f = await fixture();
  const key = randomUUID();
  const created = await f.submit(key).expect(201);
  const order = created.body.data;
  expect(order.orderNumber).toMatch(/^NP-\d{4}-\d{6,}$/);
  expect(order.totalPln).toBe(35000);
  expect(order.items).toHaveLength(35);
  expect(order.startDate).toBe(f.plan.weekStart.toISOString());
  expect(order.endDate).toBe(f.plan.days.at(-1)?.date.toISOString());
  expect(
    order.items
      .map(
        (item: { deliveryDate: string; slot: string; mealId: string }) =>
          `${item.deliveryDate}/${item.slot}/${item.mealId}`,
      )
      .sort(),
  ).toEqual(
    f.plan.days
      .flatMap((day) =>
        day.items.map((item) => `${day.date.toISOString()}/${item.slot}/${item.mealId}`),
      )
      .sort(),
  );
  expect(order.history).toMatchObject([{ from: null, to: 'PENDING_PAYMENT' }]);
  expect(order.addressSnapshot.street).toBe('Testowa 1');
  const pending = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: order.id } });
  const envelope = eventEnvelopeSchema.parse(pending.payload);
  expect(orderCreatedPayloadSchema.parse(envelope.payload)).toMatchObject({
    mealPlanId: f.plan.id,
    amount: 35000,
  });
  await publishOrderEvents(db, redis);
  await createOrderProjector(recoDb, redis, randomUUID(), () => {})();
  expect((await recoDb.mealPlan.findUniqueOrThrow({ where: { id: f.plan.id } })).status).toBe(
    'ORDERED',
  );
  f.state.price = 2000;
  f.address.street = 'Nowy adres 99';
  f.state.offline = true;
  const calls = f.state.calls;
  const replay = await f.submit(key).expect(200);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  expect(replay.body.data).toEqual(order);
  expect(f.state.calls).toBe(calls);
  await f.submit().expect(409);
  await f.submit(key, { mealPlanId: randomUUID() }).expect(409);
});

it('serializes concurrent retries and rejects a second key even before the order.created projection', async () => {
  const f = await fixture();
  const key = randomUUID();
  const responses = await Promise.all(Array.from({ length: 5 }, () => f.submit(key)));
  expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
  expect(new Set(responses.map((r) => r.body.data.id)).size).toBe(1);
  expect(await db.order.count({ where: { mealPlanId: f.plan.id } })).toBe(1);
  expect(await db.outboxEvent.count({ where: { aggregateId: responses[0].body.data.id } })).toBe(1);
  expect((await recoDb.mealPlan.findUniqueOrThrow({ where: { id: f.plan.id } })).status).toBe(
    'ACCEPTED',
  );
  await f.submit().expect(409);
  const second = await fixture();
  const conflict = await Promise.all([second.submit(), second.submit()]);
  expect(conflict.map((r) => r.status).sort()).toEqual([201, 409]);
});

it('requires JWT, a valid key and a strict body before querying dependencies', async () => {
  const f = await fixture();
  await request(f.app).post('/api/v1/orders').send({ mealPlanId: f.plan.id }).expect(401);
  await request(f.app)
    .post('/api/v1/orders')
    .auth(f.token, { type: 'bearer' })
    .send({ mealPlanId: f.plan.id })
    .expect(400);
  for (const addition of [
    { totalPln: 1 },
    { items: [] },
    { startDate: '2030-01-01' },
    { addressId: 'invalid-address-id' },
  ])
    await f.submit(randomUUID(), { mealPlanId: f.plan.id, ...addition }).expect(400);
  await f.submit('invalid key with spaces').expect(400);
  expect(f.state.calls).toBe(0);
});

it('freezes the explicitly selected address, preserves replay, and rejects a changed address with the same key', async () => {
  const f = await fixture(),
    key = randomUUID();
  const body = { mealPlanId: f.plan.id, addressId: f.address.id };
  const first = await f.submit(key, body).expect(201);
  expect(first.body.data.addressSnapshot.id).toBe(f.address.id);
  f.state.addressOffline = true;
  await f.submit(key, body).expect(200);
  await f.submit(key, { ...body, addressId: randomUUID() }).expect(409);
  const mismatch = await fixture();
  await mismatch
    .submit(randomUUID(), { mealPlanId: mismatch.plan.id, addressId: randomUUID() })
    .expect(503);
  expect(await db.order.count({ where: { mealPlanId: mismatch.plan.id } })).toBe(0);
});

it('rejects foreign and unaccepted plans, past dates and less than 48 hours lead time', async () => {
  const f = await fixture();
  const stranger = issueAccessToken({ id: randomUUID(), role: 'CLIENT' }, config.jwtSecret);
  await f.submit(randomUUID(), undefined, stranger).expect(403);
  const draft = await fixture({ accepted: false });
  await draft.submit().expect(409);
  for (const startOffset of [-1, 0, 1]) {
    const short = await fixture({ startOffset });
    await short.submit().expect(400);
    expect(await db.order.count({ where: { mealPlanId: short.plan.id } })).toBe(0);
  }
  const now = new Date();
  expect(() => assertDeliveryLeadTime(new Date(now.getTime() + 48 * 3600000), now)).not.toThrow();
  expect(() => assertDeliveryLeadTime(new Date(now.getTime() + 48 * 3600000 - 1), now)).toThrow();
});

it('rejects stale prices, unavailable validation and missing addresses without persisting', async () => {
  for (const setup of ['stale', 'offline', 'missing', 'usersOffline'] as const) {
    const f = await fixture();
    if (setup === 'stale') f.state.price++;
    if (setup === 'offline') f.state.offline = true;
    if (setup === 'missing') f.state.missingAddress = true;
    if (setup === 'usersOffline') f.state.addressOffline = true;
    await f.submit().expect(setup === 'stale' ? 409 : setup === 'missing' ? 400 : 503);
    expect(await db.order.count({ where: { mealPlanId: f.plan.id } })).toBe(0);
  }
});

it('rejects incomplete dates, duplicate slots or inconsistent pricing from a dependency', async () => {
  for (const offerTransform of [
    (v: MutableOffer) => {
      v.data.plan.days.pop();
    },
    (v: MutableOffer) => {
      v.data.plan.days[1].date = v.data.plan.days[0].date;
    },
    (v: MutableOffer) => {
      v.data.plan.days[0].items[1].slot = v.data.plan.days[0].items[0].slot;
    },
    (v: MutableOffer) => {
      v.data.plan.totalCostPln++;
    },
  ]) {
    const f = await fixture({ offerTransform });
    await f.submit().expect(503);
    expect(await db.order.count({ where: { mealPlanId: f.plan.id } })).toBe(0);
  }
});

it('rolls back the order, all items and history when outbox insertion fails', async () => {
  const f = await fixture();
  const counts = [
    await db.order.count(),
    await db.orderItem.count(),
    await db.orderStatusHistory.count(),
    await db.outboxEvent.count(),
  ];
  await admin.query(
    `ALTER TABLE "${schema}"."OutboxEvent" ADD CONSTRAINT fail_order_event CHECK (type <> 'order.created') NOT VALID`,
  );
  try {
    await f.submit().expect(500);
  } finally {
    await admin.query(`ALTER TABLE "${schema}"."OutboxEvent" DROP CONSTRAINT fail_order_event`);
  }
  expect([
    await db.order.count(),
    await db.orderItem.count(),
    await db.orderStatusHistory.count(),
    await db.outboxEvent.count(),
  ]).toEqual(counts);
});

it('does not publish a later state event ahead of an earlier event waiting for retry', async () => {
  const f = await fixture();
  const order = (await f.submit().expect(201)).body.data;
  await transition(
    db,
    order.id,
    'PAID',
    'Test payment',
    {
      kind: 'payment',
      event: {
        eventId: randomUUID(),
        type: 'payment.succeeded',
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        producer: 'payments-service',
        payload: {
          orderId: order.id,
          paymentId: randomUUID(),
          sessionId: 'cs_test_ordering',
          amount: order.totalPln,
          currency: 'PLN',
          paidAt: new Date().toISOString(),
        },
      },
    },
    randomUUID(),
  );
  await db.outboxEvent.updateMany({
    where: { aggregateId: order.id, sequence: 1 },
    data: { nextAttemptAt: new Date(Date.now() + 60000) },
  });
  await publishOrderEvents(db, redis);
  const later = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: order.id, sequence: 2 },
  });
  expect(later.status).toBe('PENDING');
  expect(later.attempts).toBe(0);
  await db.outboxEvent.updateMany({
    where: { aggregateId: order.id, sequence: 1 },
    data: { nextAttemptAt: null },
  });
  await publishOrderEvents(db, redis);
  expect(
    (await db.outboxEvent.findMany({ where: { aggregateId: order.id } })).map(
      (event) => event.status,
    ),
  ).toEqual(['PUBLISHED', 'PUBLISHED']);
});

it('keeps committed events pending during a Redis outage and publishes after recovery with the same eventId', async () => {
  const f = await fixture();
  const order = (await f.submit().expect(201)).body.data;
  const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: order.id } });
  const offline = createRedisClient('redis://127.0.0.1:1', {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    commandTimeout: 20,
  });
  try {
    await publishOrderEvents(db, offline);
  } finally {
    offline.disconnect();
  }
  const pending = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
  expect(pending.status).toBe('PENDING');
  expect(pending.attempts).toBe(1);
  await db.outboxEvent.update({ where: { id: event.id }, data: { nextAttemptAt: null } });
  await publishOrderEvents(db, redis);
  const sent = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
  expect(sent.status).toBe('PUBLISHED');
  expect(eventEnvelopeSchema.parse(sent.payload).eventId).toBe(event.id);
});
