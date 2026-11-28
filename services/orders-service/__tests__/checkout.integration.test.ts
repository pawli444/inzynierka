import { issueAccessToken } from '@nutriplan/common';
import { jest } from '@jest/globals';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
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
import { processSubscriptionRenewals } from '../src/subscription-renewals.ts';
import { createRecommendationsDatabase } from '../../recommendations-service/src/database.ts';
import { createRecommendationsApp } from '../../recommendations-service/src/app.ts';
import {
  saveGeneratedPlan,
  type SavePlanInput,
} from '../../recommendations-service/src/plans/repository.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../../recommendations-service/src/evaluation/config.ts';
import { MEAL_SLOTS } from '../../recommendations-service/src/domain/types.ts';
import { createOrderProjector } from '../../recommendations-service/src/plans/order-projection.ts';
import { createMenuApp } from '../../menu-service/src/app.ts';
import { createMenuDatabase } from '../../menu-service/src/database.ts';
import { createMenuRouter } from '../../menu-service/src/menu/routes.ts';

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
    await connection.query(
      await readFile(
        new URL('../prisma/migrations/202611250001_discount_codes/migration.sql', import.meta.url),
        'utf8',
      ),
    );
    await connection.query(
      await readFile(
        new URL(
          '../prisma/migrations/202611250002_checkout_cancellations/migration.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    for (const migration of [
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
    await connection.query(`SET search_path TO "${recoSchema}"`);
    for (const migration of [
      '202611110001_meal_plans',
      '202611110003_plan_projection',
      '202611110004_consumer_failures',
      '202611250001_plan_edits',
      '202611260001_renewal_plan',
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
  weeklyBudgetPln = 70000,
  pricePln = 1000,
  offerTransform,
  userId = randomUUID(),
  menu,
}: {
  startOffset?: number;
  accepted?: boolean;
  weeklyBudgetPln?: number;
  pricePln?: number;
  offerTransform?: (value: MutableOffer) => void;
  userId?: string;
  menu?: {
    initialize: (candidate: SavePlanInput['candidate']) => Promise<number>;
    read: (resource: string) => Promise<Response>;
  };
} = {}) {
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
      weeklyBudgetPln,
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
            pricePln,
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
  if (menu) data.menuVersion = await menu.initialize(data.candidate);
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
    price: pricePln,
  };
  const sources = (async (resource: string | URL | Request) => {
    const url = new URL(String(resource));
    if (url.host === 'users.test')
      return Response.json({
        data: { ...data.profile, profileVersion: 1, mealsPerDay: 5, restrictions: [] },
      });
    if (menu) return menu.read(url.pathname + url.search);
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
  return { app, token, userId, plan: saved, address, state, submit, fetchImpl };
}

async function dueSubscription() {
  const source = await fixture();
  const initial = await source.submit().expect(201);
  await db.order.update({ where: { id: initial.body.data.id }, data: { status: 'CONFIRMED' } });
  const nextWeekStart = new Date(new Date().toISOString().slice(0, 10));
  nextWeekStart.setUTCDate(nextWeekStart.getUTCDate() + 7 + ((8 - nextWeekStart.getUTCDay()) % 7));
  const subscription = await db.subscription.create({
    data: {
      userId: source.userId,
      initialOrderId: initial.body.data.id,
      nextWeekStart,
      nextRenewalAt: new Date(Date.now() - 120_000),
      renewalReminderQueuedAt: new Date(Date.now() - 49 * 3_600_000),
      paymentMandateId: randomUUID(),
      consentVersion: 'weekly-v1',
      maxTotalPln: 35000,
    },
  });
  return { ...source, subscription };
}

it('creates one capped 35-meal renewal across concurrent workers and advances its weekly schedule atomically', async () => {
  const { subscription, fetchImpl, submit } = await dueSubscription();
  const retry = jest.fn();
  await Promise.all([
    processSubscriptionRenewals(db, config, fetchImpl, retry),
    processSubscriptionRenewals(db, config, fetchImpl, retry),
  ]);
  expect(retry).not.toHaveBeenCalled();
  const orders = await db.order.findMany({
    where: { renewalSubscriptionId: subscription.id },
    include: { items: true, history: true },
  });
  expect(orders).toHaveLength(1);
  const [order] = orders;
  expect(order).toMatchObject({
    totalPln: 35000,
    startDate: subscription.nextWeekStart,
    status: 'PENDING_PAYMENT',
  });
  expect(order.items).toHaveLength(35);
  expect(order.history).toHaveLength(1);
  expect(
    await db.outboxEvent.count({ where: { aggregateId: order.id, type: 'order.created' } }),
  ).toBe(1);
  const updated = await db.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
  expect(updated.nextWeekStart.getTime()).toBe(
    subscription.nextWeekStart.getTime() + 7 * 86_400_000,
  );
  expect(updated.nextRenewalId).not.toBe(subscription.nextRenewalId);
  expect(updated.renewalReminderQueuedAt).toBeNull();
  await submit(order.idempotencyKey, { mealPlanId: order.mealPlanId }).expect(400);
});

it('does not create a renewal after a pause commits while the planner is in flight', async () => {
  const { subscription, fetchImpl, app, token } = await dueSubscription();
  const mockFetch: typeof fetch = async (url, init) => {
    if (new URL(String(url)).pathname === '/internal/meal-plans/renewal') {
      await request(app)
        .post(`/api/v1/subscriptions/${subscription.id}/pause`)
        .auth(token, { type: 'bearer' })
        .expect(200);
    }
    return fetchImpl(url, init);
  };
  await processSubscriptionRenewals(db, config, mockFetch);
  expect(await db.order.count({ where: { renewalSubscriptionId: subscription.id } })).toBe(0);
  expect(await db.subscription.findUnique({ where: { id: subscription.id } })).toMatchObject({
    status: 'PAUSED',
    nextWeekStart: subscription.nextWeekStart,
    nextRenewalId: subscription.nextRenewalId,
  });
});

const discountPath = '/api/v1/admin/orders/discounts';
function rules() {
  return {
    type: 'PERCENT' as const,
    value: 10,
    startsAt: new Date(Date.now() - 3600000).toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    maxUses: 2,
    maxUsesPerUser: 1,
    minimumOrderPln: 30000,
  };
}

it('manages discounts only for admins and rejects expired and fully discounted orders', async () => {
  const f = await fixture();
  const code = `TEST-${randomUUID().slice(0, 8)}`;
  const admin = issueAccessToken({ id: randomUUID(), role: 'ADMIN' }, config.jwtSecret);
  const quote = (code: string) =>
    request(f.app)
      .post('/api/v1/orders/validate-discount')
      .auth(f.token, { type: 'bearer' })
      .send({ code, mealPlanId: f.plan.id });
  const expired = {
    ...rules(),
    startsAt: '2020-01-01T00:00:00Z',
    expiresAt: '2020-01-02T00:00:00Z',
  };
  await request(f.app)
    .post(discountPath)
    .auth(f.token, { type: 'bearer' })
    .send({ ...expired, code })
    .expect(403);
  await request(f.app)
    .post(discountPath)
    .auth(admin, { type: 'bearer' })
    .send({ ...expired, code: '!!!' })
    .expect(400);
  const created = await request(f.app)
    .post(discountPath)
    .auth(admin, { type: 'bearer' })
    .send({ ...expired, code })
    .expect(201);
  const id = created.body.data.id;
  const row = `${discountPath}/${id}`;
  await request(f.app).get(row).auth(f.token, { type: 'bearer' }).expect(403);
  await request(f.app).put(row).auth(f.token, { type: 'bearer' }).send(rules()).expect(403);
  await request(f.app).delete(row).auth(f.token, { type: 'bearer' }).expect(403);
  await request(f.app).get(discountPath).auth(f.token, { type: 'bearer' }).expect(403);
  await request(f.app)
    .post(discountPath)
    .auth(admin, { type: 'bearer' })
    .send({ ...rules(), code: code.toLowerCase() })
    .expect(409);
  await quote(code).expect(400);
  await request(f.app)
    .put(row)
    .auth(admin, { type: 'bearer' })
    .send({ ...rules(), value: 101 })
    .expect(400);
  await request(f.app)
    .put(row)
    .auth(admin, { type: 'bearer' })
    .send({ ...rules(), value: 100 })
    .expect(200);
  await quote(code).expect(400);
  await f
    .submit(randomUUID(), { mealPlanId: f.plan.id, discountCode: code, expectedTotalPln: 200 })
    .expect(400);
  expect(await db.order.count({ where: { mealPlanId: f.plan.id } })).toBe(0);
  await request(f.app)
    .put(row)
    .auth(admin, { type: 'bearer' })
    .send({ ...rules(), type: 'FIXED', value: 999 })
    .expect(200);
  const fixed = await quote(code.toLowerCase()).expect(200);
  expect(fixed.body.data).toEqual({
    code: code.toUpperCase(),
    subtotalPln: 35000,
    discountPln: 999,
    totalPln: 34001,
  });
  await request(f.app)
    .delete(row)
    .auth(admin, { type: 'bearer' })
    .send({ unexpected: true })
    .expect(400);
  await request(f.app).delete(row).auth(admin, { type: 'bearer' }).expect(204);
  await quote(code).expect(400);
  const details = await request(f.app).get(row).auth(admin, { type: 'bearer' }).expect(200);
  expect(details.body.data).toMatchObject({ enabled: false, uses: 0 });
  await request(f.app).get(discountPath).auth(admin, { type: 'bearer' }).expect(200);
});

it('keeps historical order totals and item prices unchanged after a menu API price edit', async () => {
  const menuSchema = `${schema}_menu`;
  const url = new URL(base);
  url.searchParams.set('schema', menuSchema);
  const menuDb = createMenuDatabase(url.href);
  await admin.query(`CREATE SCHEMA "${menuSchema}"`);
  try {
    const setup = await admin.connect();
    try {
      await setup.query(`SET search_path TO "${menuSchema}"`);
      const migrations = new URL('../../menu-service/prisma/migrations/', import.meta.url);
      const files = (await readdir(migrations, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      for (const file of files)
        await setup.query(await readFile(new URL(file + '/migration.sql', migrations), 'utf8'));
    } finally {
      setup.release();
    }
    const menuConfig = { ...config, jsonBodyLimit: '1mb', snapshotTtlSeconds: 300 };
    const logger = { error() {}, info() {}, warn() {} };
    const menuApp = createMenuApp({
      config: menuConfig,
      logger,
      menuRouter: createMenuRouter({ db: menuDb, redis, config: menuConfig, logger }),
    });
    const f = await fixture({
      menu: {
        async initialize(candidate) {
          await menuDb.meal.createMany({
            data: candidate.days.flatMap(({ items }) =>
              items.map(({ meal }) => ({
                id: meal.id,
                slug: meal.id,
                name: meal.name,
                description: 'Przykładowy posiłek do weryfikacji migawki zamówienia',
                category: meal.category,
                pricePln: meal.pricePln,
                calories: meal.calories,
                proteinG: meal.proteinG,
                carbsG: meal.carbsG,
                fatG: meal.fatG,
                weightG: 350,
                dietTags: [],
              })),
            ),
          });
          return (await menuDb.menuState.findUniqueOrThrow({ where: { id: 1 } })).version;
        },
        async read(resource) {
          const response = await request(menuApp)
            .get(resource)
            .set('X-Service-Token', config.serviceToken);
          return Response.json(response.body, { status: response.status });
        },
      },
    });
    const { body } = await f.submit().expect(201);
    const { id } = body.data;
    const mealId = body.data.items[0].mealId;
    const adminToken = issueAccessToken({ id: randomUUID(), role: 'ADMIN' }, config.jwtSecret);
    const updated = await request(menuApp)
      .patch(`/api/v1/admin/meals/${mealId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ pricePln: 1750 })
      .expect(200);
    expect(updated.body.data.pricePln).toBe(1750);
    const customer = (
      await request(f.app).get(`/api/v1/orders/${id}`).auth(f.token, { type: 'bearer' }).expect(200)
    ).body.data;
    const internal = (
      await request(f.app)
        .get(`/internal/orders/${id}`)
        .set('X-Service-Token', config.serviceToken)
        .expect(200)
    ).body.data;
    expect(customer.totalPln).toBe(35000);
    expect(
      customer.days.flatMap((day) => day.items).find((item) => item.mealId === mealId).unitPricePln,
    ).toBe(1000);
    expect(internal.totalPln).toBe(35000);
    expect(internal.items.find((item) => item.mealId === mealId).unitPricePln).toBe(1000);
  } finally {
    await menuDb.$disconnect();
    await admin.query(`DROP SCHEMA "${menuSchema}" CASCADE`);
  }
});

it('prices coupons atomically across concurrent orders and preserves idempotent replay', async () => {
  const code = `ONCE-${randomUUID().slice(0, 8)}`.toUpperCase();
  const registration = rules();
  const promo = await db.discountCode.create({
    data: {
      ...registration,
      code,
      startsAt: new Date(registration.startsAt),
      expiresAt: new Date(registration.expiresAt),
      maxUses: 1,
    },
  });
  const contenders = await Promise.all([fixture(), fixture()]);
  const keys = contenders.map(() => randomUUID());
  const bodies = contenders.map((f) => ({
    mealPlanId: f.plan.id,
    discountCode: code.toLowerCase(),
    expectedTotalPln: 31500,
  }));
  await contenders[0].submit(randomUUID(), { ...bodies[0], expectedTotalPln: 31000 }).expect(409);
  const responses = await Promise.all(
    contenders.map((f, index) => f.submit(keys[index], bodies[index])),
  );
  expect(responses.map((entry) => entry.status).sort()).toEqual([201, 400]);
  const winner = responses.findIndex((entry) => entry.status === 201);
  const { id } = responses[winner].body.data;
  expect(responses[winner].body.data).toMatchObject({
    subtotalPln: 35000,
    discountPln: 3500,
    totalPln: 31500,
  });
  const saved = await db.order.findUniqueOrThrow({ where: { id } });
  expect(saved.discountCodeId).toBe(promo.id);
  const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: id } });
  expect(event.payload).toMatchObject({ payload: { amount: 31500 } });
  const replay = await contenders[winner].submit(keys[winner], bodies[winner]).expect(200);
  expect(replay.body.data.id).toBe(id);
  await contenders[winner]
    .submit(keys[winner], { ...bodies[winner], expectedTotalPln: 31000 })
    .expect(409);
  expect(await db.order.count({ where: { discountCodeId: promo.id } })).toBe(1);
});

it('enforces the individual coupon limit across different plans', async () => {
  const first = await fixture();
  const second = await fixture({ userId: first.userId });
  const policy = rules();
  const code = `USER-${randomUUID().slice(0, 8)}`.toUpperCase();
  await db.discountCode.create({
    data: {
      ...policy,
      code,
      startsAt: new Date(policy.startsAt),
      expiresAt: new Date(policy.expiresAt),
    },
  });
  await first
    .submit(randomUUID(), {
      mealPlanId: first.plan.id,
      discountCode: code,
      expectedTotalPln: 31500,
    })
    .expect(201);
  const quote = await request(second.app)
    .post('/api/v1/orders/validate-discount')
    .auth(second.token, { type: 'bearer' })
    .send({ code, mealPlanId: second.plan.id })
    .expect(400);
  expect(quote.body.error.message).toContain('Limit użyć');
  await second
    .submit(randomUUID(), {
      mealPlanId: second.plan.id,
      discountCode: code,
      expectedTotalPln: 31500,
    })
    .expect(400);
});

it('rejects an over-limit verified order before storing the order or its event', async () => {
  const f = await fixture({ weeklyBudgetPln: 600_000, pricePln: 15_000 });
  const response = await f.submit().expect(400);
  expect(response.body.error.message).toContain('5000 zł');
  expect(await db.order.count({ where: { mealPlanId: f.plan.id } })).toBe(0);
  expect(
    await db.outboxEvent.count({
      where: {
        type: 'order.created',
        payload: { path: ['payload', 'mealPlanId'], equals: f.plan.id },
      },
    }),
  ).toBe(0);
});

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
