import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { benchmarkDatabaseUrl } from '../../../scripts/benchmark-database.ts';
import { benchmarkPgPool } from '../src/benchmark/storage.ts';
import { createRecommendationsDatabase } from '../src/database.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { MEAL_SLOTS } from '../src/domain/types.ts';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRedisClient } from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { createRecommendationsApp } from '../src/app.ts';
import { optimizeWithCascade } from '../src/optimizers/strategy.ts';
import { publishPlanEvents } from '../src/outbox.ts';
import {
  saveGeneratedPlan,
  getOwnedPlan,
  deleteDraftPlan,
  listOwnedPlans,
  planStartDate,
  type SavePlanInput,
} from '../src/plans/repository.ts';

const schema = `plans_test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(benchmarkDatabaseUrl(process.env, true));
url.searchParams.delete('schema');
const admin = benchmarkPgPool(url.toString());
url.searchParams.set('schema', schema);
const db = createRecommendationsDatabase(url.toString());
const redis = createRedisClient(
  `redis://:${process.env.TEST_REDIS_PASSWORD ?? 'test-only-password'}@127.0.0.1:${process.env.TEST_REDIS_PORT ?? '6380'}`,
);
const config = {
  port: 3004,
  databaseUrl: url.toString(),
  redisUrl: 'unused',
  jwtSecret: 'test-secret-'.repeat(4),
  serviceToken: 'test-service-'.repeat(4),
  usersUrl: 'http://users.test',
  menuUrl: 'http://menu.test',
  allowedOrigins: ['http://localhost:5173'],
};

function input(): SavePlanInput {
  return {
    userId: randomUUID(),
    weekStart: '2026-12-28',
    profileVersion: 3,
    menuVersion: 7,
    configurationId: 'test-rules',
    poolSeed: 'test-seed',
    algorithm: 'MILP',
    solveTimeMs: 12.4,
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
      days: Array.from({ length: 7 }, (_, day) => ({
        day: day + 1,
        items: MEAL_SLOTS.map((slot) => ({
          slot,
          meal: {
            id: randomUUID(),
            name: 'Local meal snapshot',
            category: slot,
            pricePln: 1000,
            calories: 400,
            proteinG: 20,
            carbsG: 50,
            fatG: 10,
            allergenCodes: [],
            version: 2,
          },
        })),
      })),
    },
  };
}

beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const connection = await admin.connect();
  try {
    await connection.query(`SET search_path TO "${schema}"`);
    await connection.query(
      await readFile(
        new URL('../prisma/migrations/202611110001_meal_plans/migration.sql', import.meta.url),
        'utf8',
      ),
    );
  } finally {
    connection.release();
  }
});
afterAll(async () => {
  await redis.quit();
  await db.$disconnect();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});

function httpFixture({
  missingProfile = false,
  menuOffline = false,
  stale = false,
  optimize,
  weeklyBudgetPln,
  mealPricePln,
}: {
  missingProfile?: boolean;
  menuOffline?: boolean;
  stale?: boolean;
  optimize?: typeof optimizeWithCascade;
  weeklyBudgetPln?: number;
  mealPricePln?: number;
} = {}) {
  const data = input();
  if (weeklyBudgetPln !== undefined) data.profile.weeklyBudgetPln = weeklyBudgetPln;
  if (mealPricePln !== undefined)
    for (const day of data.candidate.days)
      for (const item of day.items) item.meal.pricePln = mealPricePln;
  let versionReads = 0;
  const fetchImpl = (async (resource: string | URL | Request) => {
    const url = new URL(String(resource));
    if (url.host === 'menu.test' && menuOffline) throw new Error('Menu offline');
    if (url.host === 'users.test')
      return missingProfile
        ? new Response('{}', { status: 404 })
        : Response.json({
            data: {
              ...data.profile,
              mealsPerDay: 5,
              profileVersion: data.profileVersion,
              restrictions: [],
            },
          });
    if (url.pathname.endsWith('/version'))
      return Response.json({ menuVersion: stale && ++versionReads > 1 ? 8 : 7 });
    return Response.json({
      menuVersion: 7,
      meals: data.candidate.days.flatMap((day) =>
        day.items.map(({ meal }) => ({
          ...meal,
          allergens: meal.allergenCodes,
          dietTags: [],
          ingredients: [],
          isAvailable: true,
        })),
      ),
    });
  }) as typeof fetch;
  const cacheEvents: string[] = [];
  const app = createRecommendationsApp({
    db,
    config,
    redis,
    cacheMetric: (event) => cacheEvents.push(event),
    fetchImpl,
    optimize:
      optimize ??
      ((profile, selection, options) =>
        optimizeWithCascade(profile, selection, { ...options, configuredStrategy: 'greedy' })),
  });
  const token = jwt.sign({ role: 'CLIENT' }, config.jwtSecret, { subject: data.userId });
  return { app, data, token, cacheEvents };
}

it('generates and retrieves a plan through HTTP and publishes a valid event to Redis Streams', async () => {
  const { app, data, token } = httpFixture();
  const response = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const id = response.body.data.id;
  expect(response.body.data.algorithm).toBe('GREEDY');
  expect(response.body.data.days).toHaveLength(7);
  await request(app).get(`/api/v1/meal-plans/${id}`).auth(token, { type: 'bearer' }).expect(200);
  const other = jwt.sign({ role: 'CLIENT' }, config.jwtSecret, { subject: randomUUID() });
  await request(app).get(`/api/v1/meal-plans/${id}`).auth(other, { type: 'bearer' }).expect(403);
  await request(app).get(`/internal/meal-plans/${id}`).expect(403);
  await request(app)
    .get(`/internal/meal-plans/${id}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  const listing = await request(app)
    .get('/api/v1/meal-plans')
    .auth(token, { type: 'bearer' })
    .expect(200);
  expect(listing.body.data.total).toBe(1);
  await publishPlanEvents(db, redis);
  const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: id } });
  expect(event.status).toBe('PUBLISHED');
  expect(eventEnvelopeSchema.safeParse(event.payload).success).toBe(true);
  await request(app).delete(`/api/v1/meal-plans/${id}`).auth(token, { type: 'bearer' }).expect(204);
});

it('returns 422 for missing profile, 503 for menu outage and 409 for a changed menu without saving', async () => {
  for (const [options, status] of [
    [{ missingProfile: true }, 422],
    [{ menuOffline: true }, 503],
    [{ stale: true }, 409],
  ] as const) {
    const { app, data, token } = httpFixture(options);
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(status);
    expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(0);
  }
});

it('requires authentication, restricts method override and limits generation to ten attempts per user', async () => {
  const { app, data, token } = httpFixture({ missingProfile: true });
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .send({ weekStart: data.weekStart })
    .expect(401);
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart, algorithm: 'milp' })
    .expect(403);
  for (let index = 0; index < 9; index++)
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(422);
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(429);
});

it('rolls back an expired generation instead of saving a late plan', async () => {
  const data = input();
  await expect(
    saveGeneratedPlan(db, { ...data, deadlineAtMs: Date.now() - 1 }),
  ).rejects.toMatchObject({ statusCode: 504 });
  expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(0);
});

it('returns a useful budget diagnosis over HTTP without running a solver or creating a plan', async () => {
  let solverCalled = false;
  const { app, data, token } = httpFixture({
    weeklyBudgetPln: 10000,
    mealPricePln: 800,
    optimize: async () => {
      solverCalled = true;
      throw new Error('Must not run');
    },
  });
  const response = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(422);
  expect(response.body.error.code).toBe('BUDGET_TOO_LOW');
  expect(response.body.error.message).toContain('280.00');
  expect(response.body.error.details.minimumBudgetPln).toBe(28000);
  expect(solverCalled).toBe(false);
  expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(0);
});

it('reuses a cached CBF pool on the second HTTP generation with the same profile and current menu', async () => {
  const { app, data, token, cacheEvents } = httpFixture();
  for (let i = 0; i < 2; i++)
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(201);
  expect(cacheEvents).toEqual(['miss', 'hit']);
});

it('stores 35 local meal snapshots, seven consecutive dates, provenance and an outbox event', async () => {
  const data = input();
  const plan = await saveGeneratedPlan(db, data);
  expect(plan.algorithm).toBe('MILP');
  expect(plan.days).toHaveLength(7);
  expect(plan.days.flatMap((day) => day.items)).toHaveLength(35);
  expect(plan.days[6].date.toISOString().slice(0, 10)).toBe('2027-01-03');
  expect(plan.totalCostPln).toBe(35000);
  expect(plan.inputSnapshot).toMatchObject({ menuVersion: 7, profileVersion: 3 });
  data.candidate.days[0].items[0].meal.name = 'Changed in menu';
  const fetched = await getOwnedPlan(db, plan.id, data.userId);
  expect(fetched.days[0].items[0].mealName).toBe('Local meal snapshot');
  expect(await db.outboxEvent.findFirst({ where: { aggregateId: plan.id } })).toMatchObject({
    type: 'mealplan.generated',
    status: 'PENDING',
  });
});

it('rejects invalid plans, non-finite nutrition and impossible dates before inserting', async () => {
  const before = await db.mealPlan.count();
  const invalid = input();
  invalid.candidate.days[0].items[0].meal.allergenCodes = ['MILK'];
  invalid.profile.excludedAllergens = ['MILK'];
  await expect(saveGeneratedPlan(db, invalid)).rejects.toMatchObject({ statusCode: 422 });
  const nan = input();
  nan.candidate.days[0].items[0].meal.proteinG = NaN;
  await expect(saveGeneratedPlan(db, nan)).rejects.toMatchObject({ statusCode: 400 });
  expect(() => planStartDate('2026-02-30')).toThrow();
  expect(await db.mealPlan.count()).toBe(before);
});

it('rolls back the complete plan when creating its outbox event fails', async () => {
  const data = input();
  await admin.query(
    `ALTER TABLE "${schema}"."OutboxEvent" ADD CONSTRAINT reject_generated CHECK (type <> 'mealplan.generated') NOT VALID`,
  );
  try {
    await expect(saveGeneratedPlan(db, data)).rejects.toThrow();
    expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(0);
  } finally {
    await admin.query(`ALTER TABLE "${schema}"."OutboxEvent" DROP CONSTRAINT reject_generated`);
  }
});

it('enforces ownership and permits deletion only while a plan remains DRAFT', async () => {
  const data = input();
  const plan = await saveGeneratedPlan(db, data);
  await expect(getOwnedPlan(db, plan.id, randomUUID())).rejects.toMatchObject({ statusCode: 403 });
  await expect(deleteDraftPlan(db, plan.id, randomUUID())).rejects.toMatchObject({
    statusCode: 403,
  });
  expect((await listOwnedPlans(db, data.userId)).total).toBe(1);
  await db.mealPlan.update({ where: { id: plan.id }, data: { status: 'ACCEPTED' } });
  await expect(deleteDraftPlan(db, plan.id, data.userId)).rejects.toMatchObject({
    statusCode: 409,
  });
  await db.mealPlan.update({ where: { id: plan.id }, data: { status: 'DRAFT' } });
  await deleteDraftPlan(db, plan.id, data.userId);
  expect(await db.mealPlanDay.count({ where: { planId: plan.id } })).toBe(0);
  await expect(getOwnedPlan(db, plan.id, data.userId)).rejects.toMatchObject({ statusCode: 404 });
});
