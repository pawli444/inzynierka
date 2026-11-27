import { issueAccessToken } from '@nutriplan/common';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { benchmarkDatabaseUrl } from '../../../scripts/benchmark-database.ts';
import { benchmarkEnvironment } from '../src/benchmark/environment.ts';
import { benchmarkSolverInput, generateBenchmarkInstance } from '../src/benchmark/instances.ts';
import { benchmarkPgPool } from '../src/benchmark/storage.ts';
import { createRecommendationsDatabase } from '../src/database.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { MEAL_SLOTS } from '../src/domain/types.ts';
import request from 'supertest';
import { createRedisClient } from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { createRecommendationsApp } from '../src/app.ts';
import { optimizeWithCascade } from '../src/optimizers/strategy.ts';
import { publishPlanEvents } from '../src/outbox.ts';
import { createCacheInvalidator, invalidatePlanCache } from '../src/plans/cache-invalidation.ts';
import { performance } from 'node:perf_hooks';
import { poolUserScope } from '../src/plans/pool-cache.ts';
import { explainStoredPlan, narratePlan } from '../src/plans/explanation.ts';
import { archiveOldPlans, applyOrderCreated } from '../src/plans/lifecycle.ts';
import { createOrderProjector } from '../src/plans/order-projection.ts';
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
    for (const migration of [
      '202611110003_plan_projection',
      '202611110004_consumer_failures',
      '202611250001_plan_edits',
      '202611260001_renewal_plan',
      '202611270001_manual_plans',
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
  redisClient = redis,
  catalogSize,
  benchmarkInput,
}: {
  missingProfile?: boolean;
  menuOffline?: boolean;
  stale?: boolean;
  optimize?: typeof optimizeWithCascade;
  weeklyBudgetPln?: number;
  mealPricePln?: number;
  redisClient?: typeof redis;
  catalogSize?: number;
  benchmarkInput?: ReturnType<typeof benchmarkSolverInput>;
} = {}) {
  const data = input();
  if (benchmarkInput) data.profile = benchmarkInput.profile;
  if (weeklyBudgetPln !== undefined) data.profile.weeklyBudgetPln = weeklyBudgetPln;
  if (mealPricePln !== undefined)
    for (const day of data.candidate.days)
      for (const item of day.items) item.meal.pricePln = mealPricePln;
  let versionReads = 0;
  const sourceMeals = data.candidate.days.flatMap((day) => day.items.map(({ meal }) => meal));
  const sourceCatalog =
    benchmarkInput?.mealPool ??
    (catalogSize
      ? MEAL_SLOTS.flatMap((category) =>
          Array.from({ length: catalogSize / 5 }, () => ({
            ...sourceMeals.find((meal) => meal.category === category)!,
            id: randomUUID(),
          })),
        )
      : sourceMeals);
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
              restrictions: data.profile.excludedAllergens.map((value) => ({
                type: 'ALLERGEN',
                value,
              })),
            },
          });
    if (url.pathname.endsWith('/version'))
      return Response.json({ menuVersion: stale && ++versionReads > 1 ? 8 : data.menuVersion });
    return Response.json({
      menuVersion: data.menuVersion,
      meals: sourceCatalog.map((meal) => ({
        ...meal,
        allergens: meal.allergenCodes,
        dietTags: [],
        ingredients: [],
        isAvailable: true,
      })),
    });
  }) as typeof fetch;
  const cacheEvents: string[] = [];
  const app = createRecommendationsApp({
    db,
    config,
    redis: redisClient,
    cacheMetric: (event) => cacheEvents.push(event),
    fetchImpl,
    optimize:
      optimize ??
      ((profile, selection, options) =>
        optimizeWithCascade(profile, selection, { ...options, configuredStrategy: 'greedy' })),
  });
  const token = issueAccessToken({ id: data.userId, role: 'CLIENT' }, config.jwtSecret);
  return { app, data, token, cacheEvents, sourceCatalog };
}

it('stores an exact hand-picked week, checks live availability and runs no solver', async () => {
  const { app, data, token, sourceCatalog } = httpFixture({
    optimize: async () => {
      throw new Error('Manual plans must bypass the solver');
    },
  });
  data.profile.excludedAllergens = ['GLUTEN'];
  const weekStart = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const selections = data.candidate.days.map(({ items }) =>
    Object.fromEntries(items.map(({ slot, meal }) => [slot, meal.id])),
  );
  const path = '/api/v1/meal-plans/generate';
  const send = (body: object) => request(app).post(path).auth(token, { type: 'bearer' }).send(body);
  await request(app).post(path).send({ weekStart, selections }).expect(401);
  await send({ weekStart, selections: selections.slice(0, 6) }).expect(400);
  await send({ weekStart: '2000-01-01', selections }).expect(400);
  await send({ weekStart, selections, algorithm: 'milp' }).expect(400);
  sourceCatalog[0].allergenCodes = ['GLUTEN'];
  const blocked = await send({ weekStart, selections }).expect(422);
  expect(blocked.body.error.details).toContainEqual({
    day: 1,
    slot: 'BREAKFAST',
    code: 'MEAL_UNAVAILABLE_OR_RESTRICTED',
  });
  sourceCatalog[0].allergenCodes = [];
  sourceCatalog[0].calories = 100;
  const imbalanced = await send({ weekStart, selections }).expect(422);
  expect(imbalanced.body.error.details).toContainEqual(
    expect.objectContaining({
      day: 1,
      code: 'CALORIES_BELOW_MINIMUM',
    }),
  );
  sourceCatalog[0].calories = 400;
  expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(0);
  const saved = await send({ weekStart, selections }).expect(201);
  expect(saved.body.data).toMatchObject({
    algorithm: 'MANUAL',
    status: 'DRAFT',
    totalCostPln: 35000,
    solveTimeMs: 0,
  });
  expect(
    saved.body.data.days.map(({ items }: { items: { slot: string; mealId: string }[] }) =>
      Object.fromEntries(items.map(({ slot, mealId }) => [slot, mealId])),
    ),
  ).toEqual(selections);
  await request(app)
    .patch(`/api/v1/meal-plans/${saved.body.data.id}/accept`)
    .auth(token, { type: 'bearer' })
    .send({})
    .expect(200);
});

it('fills an incomplete week with the real solver and stores only hand-picked slots as locked', async () => {
  const { app, data, token } = httpFixture({
    optimize: (profile, selection, options) =>
      optimizeWithCascade(profile, selection, { ...options, configuredStrategy: 'milp' }),
  });
  const breakfast = data.candidate.days[0].items[0].meal.id;
  const dinner = data.candidate.days[0].items[4].meal.id;
  const selections = [{}, { BREAKFAST: breakfast }, {}, {}, {}, {}, { DINNER: dinner }];
  const weekStart = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const send = (choices: object[]) =>
    request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart, selections: choices });
  await send(Array.from({ length: 7 }, () => ({}))).expect(400);
  await send([{ LUNCH: breakfast }, {}, {}, {}, {}, {}, {}]).expect(422);
  await send([
    { BREAKFAST: breakfast },
    { BREAKFAST: breakfast },
    { BREAKFAST: breakfast },
    {},
    {},
    {},
    {},
  ]).expect(422);
  const result = await send(selections).expect(201);
  expect(result.body.data).toMatchObject({ status: 'DRAFT', feasible: true, algorithm: 'MILP' });
  const week = await getOwnedPlan(db, result.body.data.id, data.userId);
  expect(week.days.flatMap(({ items }) => items)).toHaveLength(35);
  expect(
    week.days.flatMap(({ dayOfWeek, items }) =>
      items
        .filter(({ isLocked }) => isLocked)
        .map(({ slot, mealId }) => ({ day: dayOfWeek, slot, mealId })),
    ),
  ).toEqual([
    { day: 2, slot: 'BREAKFAST', mealId: breakfast },
    { day: 7, slot: 'DINNER', mealId: dinner },
  ]);
});

it('protects draft edits and alternatives, preserves locks, previews impact and undoes the last edit', async () => {
  const { app, data, token, sourceCatalog } = httpFixture();
  const choice = { ...sourceCatalog[0], id: randomUUID(), name: 'New choice', pricePln: 950 };
  const allergen = {
    ...choice,
    id: randomUUID(),
    name: 'Filtered choice',
    allergenCodes: ['GLUTEN'],
  };
  sourceCatalog.push(choice, allergen);
  data.profile.excludedAllergens = ['GLUTEN'];
  const plan = await saveGeneratedPlan(db, data);
  const day = plan.days[0];
  const target = day.items.find((item) => item.slot === choice.category)!;
  const locked = day.items.find((item) => item.slot !== choice.category)!;
  const base = `/api/v1/meal-plans/${plan.id}`;
  const item = `${base}/items/${target.id}`;
  const outsider = issueAccessToken({ id: randomUUID(), role: 'ADMIN' }, config.jwtSecret);
  const send = (path: string, body: object, bearer = token) =>
    request(app).post(path).auth(bearer, { type: 'bearer' }).send(body);
  await request(app).get(`${item}/alternatives`).expect(401);
  await request(app).get(`${item}/alternatives`).auth(outsider, { type: 'bearer' }).expect(403);
  await send(`${item}/swap`, { expectedRevision: 0, mealId: choice.id }, outsider).expect(403);
  await send(`${base}/reoptimize`, { expectedRevision: 0, lockedItemIds: [] }, outsider).expect(
    403,
  );
  await send(`${base}/undo`, { expectedRevision: 0 }, outsider).expect(403);
  await send(`${base}/undo`, { expectedRevision: -1 }).expect(400);
  await send(`${base}/reoptimize`, {
    expectedRevision: 0,
    day: 1,
    lockedItemIds: [randomUUID()],
  }).expect(400);
  await send(`${item}/swap`, { expectedRevision: 0, mealId: allergen.id }).expect(400);
  const alternatives = await request(app)
    .get(`${item}/alternatives`)
    .auth(token, { type: 'bearer' })
    .expect(200);
  expect(alternatives.body.data.map((meal: { id: string }) => meal.id)).toContain(choice.id);
  expect(alternatives.body.data.map((meal: { id: string }) => meal.id)).not.toContain(allergen.id);
  const body = { expectedRevision: 0, lockedItemIds: [locked.id], mealId: choice.id };
  const preview = await send(`${item}/swap`, { ...body, preview: true }).expect(200);
  expect(preview.body.data.plan).toBeNull();
  expect(preview.body.data.comparison.after.totalCostPln).toBe(34950);
  expect((await getOwnedPlan(db, plan.id, plan.userId)).editRevision).toBe(0);
  await send(`${item}/swap`, { ...body, expectedPreview: '0'.repeat(64) }).expect(409);

  const started = performance.now();
  const updated = (
    await send(`${item}/swap`, {
      ...body,
      expectedPreview: preview.body.data.previewFingerprint,
    }).expect(200)
  ).body.data;
  expect(performance.now() - started).toBeLessThan(1000);
  expect(updated.plan.editRevision).toBe(1);
  expect(updated.canUndo).toBe(true);
  expect(updated.plan.days[0].items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: locked.id, mealId: locked.mealId, isLocked: true }),
      expect.objectContaining({ id: target.id, mealId: choice.id }),
    ]),
  );
  expect(
    updated.plan.days.slice(1).map((entry) => entry.items.map((item) => item.mealId).sort()),
  ).toEqual(plan.days.slice(1).map((entry) => entry.items.map((item) => item.mealId).sort()));
  await send(`${item}/swap`, body).expect(409);
  const undo = (await send(`${base}/undo`, { expectedRevision: 1 }).expect(200)).body.data;
  expect(undo.plan.editRevision).toBe(2);
  expect(undo.plan.totalCostPln).toBe(plan.totalCostPln);
  expect(undo.plan.days[0].items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: locked.id, mealId: locked.mealId, isLocked: false }),
      expect.objectContaining({ id: target.id, mealId: target.mealId }),
    ]),
  );
  await send(`${base}/undo`, { expectedRevision: 2 }).expect(409);
  const allLocked = plan.days.flatMap((day) => day.items.map(({ id }) => id));
  const all = (
    await send(`${base}/reoptimize`, { expectedRevision: 2, lockedItemIds: allLocked }).expect(200)
  ).body.data;
  expect(all.plan.editRevision).toBe(3);
  expect(all.comparison.before).toEqual(all.comparison.after);
  expect(all.changes).toEqual([]);
  expect(all.plan.days.every((day) => day.items.every((item) => item.isLocked))).toBe(true);
  await request(app).patch(`${base}/accept`).auth(token, { type: 'bearer' }).expect(200);
  await send(`${base}/reoptimize`, { expectedRevision: 3, lockedItemIds: [] }).expect(409);
});

it('isolates renewal plan generation and reuses one accepted capped plan on retry', async () => {
  const { app, data } = httpFixture();
  const monday = new Date();
  monday.setUTCDate(monday.getUTCDate() + 7 + ((8 - monday.getUTCDay()) % 7));
  const body = {
    userId: data.userId,
    renewalId: randomUUID(),
    weekStart: monday.toISOString().slice(0, 10),
    maxTotalPln: 35000,
  };
  const path = '/internal/meal-plans/renewal';
  const send = (input: object) =>
    request(app).post(path).set('X-Service-Token', config.serviceToken).send(input);
  await request(app).post(path).send(body).expect(403);
  await send({ ...body, unexpected: true }).expect(400);
  await send({ ...body, maxTotalPln: 34999 }).expect(422);
  expect(await db.renewalPlan.findUnique({ where: { key: body.renewalId } })).toBeNull();
  const results = await Promise.all([send(body).expect(200), send(body).expect(200)]);
  expect(results[0].body).toEqual(results[1].body);
  expect(results[0].body.data).toMatchObject({ status: 'ACCEPTED', totalCostPln: 35000 });
  const id = results[0].body.data.id;
  expect(await db.outboxEvent.count({ where: { aggregateId: id } })).toBe(1);
  const orderable = (body: object) =>
    request(app)
      .post(`/internal/meal-plans/${id}/validate-order`)
      .set('X-Service-Token', config.serviceToken)
      .send(body);
  await orderable({ userId: body.userId }).expect(409);
  await orderable({ userId: body.userId, renewalId: randomUUID() }).expect(409);
  await orderable({ userId: body.userId, renewalId: body.renewalId }).expect(200);
  await send({ ...body, userId: randomUUID() }).expect(409);
  await send({ ...body, maxTotalPln: 36000 }).expect(409);
});

it('generates and retrieves a plan through HTTP and publishes a valid event to Redis Streams', async () => {
  const { app, data, token } = httpFixture();
  const response = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const id = response.body.data.id;
  expect(response.body.data.algorithm).toBe('GREEDY');
  expect(response.body.data.inputSnapshot.generationPolicy).toMatchObject({
    concurrency: 2,
    milpAttemptMs: 2000,
    deadlineMs: 8000,
  });
  expect(response.body.data.days).toHaveLength(7);
  const firstDate = planStartDate(data.weekStart);
  expect(response.body.data.weekStart).toBe(firstDate.toISOString());
  expect(response.body.data.days.map(({ date }) => date)).toEqual(
    Array.from({ length: 7 }, (_, offset) =>
      new Date(firstDate.getTime() + offset * 86_400_000).toISOString(),
    ),
  );
  await request(app).get(`/api/v1/meal-plans/${id}`).auth(token, { type: 'bearer' }).expect(200);
  const other = issueAccessToken({ id: randomUUID(), role: 'CLIENT' }, config.jwtSecret);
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

it('uses GA by default and lets an admin select MILP for one generation', async () => {
  const configured = process.env.OPTIMIZER_STRATEGY;
  delete process.env.OPTIMIZER_STRATEGY;
  try {
    const { app, data, token } = httpFixture({ optimize: optimizeWithCascade });
    const adminToken = issueAccessToken({ id: data.userId, role: 'ADMIN' }, config.jwtSecret);
    const generate = (authToken: string, algorithm?: 'milp') =>
      request(app)
        .post('/api/v1/meal-plans/generate')
        .auth(authToken, { type: 'bearer' })
        .send({ weekStart: data.weekStart, algorithm })
        .expect(201);

    const standard = await generate(token);
    const override = await generate(adminToken, 'milp');
    for (const [response, algorithm] of [
      [standard, 'GENETIC'],
      [override, 'MILP'],
    ] as const) {
      expect(response.body.data).toMatchObject({ algorithm, feasible: true });
      expect(response.body.data.inputSnapshot.optimizationAttempts[0]).toMatchObject({ algorithm });
      expect(
        await db.mealPlan.findUniqueOrThrow({ where: { id: response.body.data.id } }),
      ).toMatchObject({ algorithm });
    }
  } finally {
    if (configured === undefined) delete process.env.OPTIMIZER_STRATEGY;
    else process.env.OPTIMIZER_STRATEGY = configured;
  }
});

it('queues four HTTP MILP generations behind at most two active solvers and persists the model provenance', async () => {
  let active = 0,
    peak = 0;
  const budgets: number[] = [];
  const { app, data, token } = httpFixture({
    optimize: async (profile, selection, options) => {
      peak = Math.max(peak, ++active);
      budgets.push(options?.totalTimeLimitMs ?? 0);
      try {
        return await optimizeWithCascade(profile, selection, {
          ...options,
          configuredStrategy: 'milp',
        });
      } finally {
        active--;
      }
    },
  });
  const responses = await Promise.all(
    Array.from({ length: 4 }, () =>
      request(app)
        .post('/api/v1/meal-plans/generate')
        .auth(token, { type: 'bearer' })
        .send({ weekStart: data.weekStart })
        .expect(201),
    ),
  );
  expect(peak).toBe(2);
  expect(budgets.every((budget) => budget > 0 && budget < 8000)).toBe(true);
  expect(new Set(responses.map((response) => response.body.data.id)).size).toBe(4);
  expect(responses.every((response) => response.body.data.feasible === true)).toBe(true);
  for (const response of responses) {
    expect(response.body.data.algorithm).toBe('MILP');
    expect(response.body.data.inputSnapshot.optimizationAttempts[0]).toMatchObject({
      modelVariant: 'SAMPLED_DAY_MENUS_V1',
      pool: 'FULL',
      status: 'FEASIBLE',
    });
  }
  expect(await db.mealPlan.count({ where: { userId: data.userId } })).toBe(4);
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

it('generates four consecutive weeks over HTTP and reuses the CBF pool until inputs change', async () => {
  const { app, data, token, cacheEvents } = httpFixture();
  const dates = new Set<string>();
  for (let week = 0; week < 4; week++) {
    const start = new Date(Date.parse(data.weekStart) + week * 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    const response = await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: start })
      .expect(201);
    expect(response.body.data.weekStart).toBe(`${start}T00:00:00.000Z`);
    expect(response.body.data.days).toHaveLength(7);
    for (const day of response.body.data.days) dates.add(day.date);
  }
  expect(dates.size).toBe(28);
  expect(cacheEvents).toEqual(['miss', 'hit', 'hit', 'hit']);
  data.profile.preferredMealIds = [data.candidate.days[0].items[0].meal.id];
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  expect(cacheEvents.at(-1)).toBe('miss');
  data.profileVersion++;
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  data.profile.excludedAllergens = ['EGGS'];
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  data.menuVersion++;
  await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  expect(cacheEvents).toEqual(['miss', 'hit', 'hit', 'hit', 'miss', 'miss', 'miss', 'miss']);
});

it('measures cold/hit full HTTP generations for a 300-meal catalog after warmup', async () => {
  const { app, data, token } = httpFixture({ catalogSize: 300 });
  const generate = async () => {
    const start = performance.now();
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(201);
    return performance.now() - start;
  };
  await generate();
  await generate();
  const cold: number[] = [];
  const hit: number[] = [];
  for (let i = 0; i < 3; i++) {
    await invalidatePlanCache(redis, data.userId);
    cold.push(await generate());
    hit.push(await generate());
  }
  const measurement = {
    measurement: 'I-047-cache-http',
    catalogSize: 300,
    optimizer: 'GREEDY',
    coldMs: cold,
    hitMs: hit,
  };
  console.log(JSON.stringify(measurement));
  if (process.env.CACHE_MEASUREMENT_OUT)
    await writeFile(process.env.CACHE_MEASUREMENT_OUT, JSON.stringify(measurement, null, 2));
});

const generationMeasurementOutput = process.env.I045_MEASUREMENT_OUT;
if (generationMeasurementOutput)
  it('measures sequential GA plan generation over HTTP for I-045', async () => {
    const instance = generateBenchmarkInstance({
      scenarioId: 'S2',
      split: 'evaluation',
      instanceIndex: 0,
      masterSeed: 'nutriplan-benchmark-v1',
    });
    const benchmarkInput = benchmarkSolverInput(instance);
    const profile = benchmarkInput.profile;
    profile.targetProteinG = Math.round(profile.targetProteinG);
    profile.targetCarbsG = Math.round(profile.targetCarbsG);
    profile.targetFatG = Math.round(profile.targetFatG);
    benchmarkInput.mealPool = benchmarkInput.mealPool.map((meal, index) => ({
      ...meal,
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    }));
    expect(benchmarkInput.mealPool).toHaveLength(300);
    const samples: Array<{
      cache: 'cold' | 'warm';
      durationMs: number;
      status: number;
      algorithm?: string;
      feasible?: boolean;
    }> = [];
    for (let user = 0; user < 3; user++) {
      const { app, data, token, cacheEvents } = httpFixture({
        benchmarkInput,
        optimize: (profile, selection, options) =>
          optimizeWithCascade(profile, selection, { ...options, configuredStrategy: 'genetic' }),
      });
      const generate = () =>
        request(app)
          .post('/api/v1/meal-plans/generate')
          .auth(token, { type: 'bearer' })
          .send({ weekStart: data.weekStart });
      await generate().expect(201);
      for (let pair = 0; pair < 4; pair++) {
        await invalidatePlanCache(redis, data.userId);
        for (const cache of ['cold', 'warm'] as const) {
          const started = performance.now();
          const response = await generate();
          samples.push({
            cache,
            durationMs: performance.now() - started,
            status: response.status,
            algorithm: response.body.data?.algorithm,
            feasible: response.body.data?.feasible,
          });
        }
      }
      expect(cacheEvents).toEqual([
        'miss',
        'miss',
        'hit',
        'miss',
        'hit',
        'miss',
        'hit',
        'miss',
        'hit',
      ]);
    }
    const durations = samples.map(({ durationMs }) => durationMs).sort((a, b) => a - b);
    const p95Ms = durations[Math.ceil(0.95 * durations.length) - 1];
    await writeFile(
      generationMeasurementOutput,
      JSON.stringify(
        {
          task: 'I-045',
          date: new Date().toISOString(),
          instance: instance.id,
          catalogSize: 300,
          concurrency: 1,
          warmups: 3,
          targetMs: 3000,
          p95Ms,
          environment: await benchmarkEnvironment(process.cwd()),
          samples,
        },
        null,
        2,
      ) + '\n',
    );
    expect(samples).toHaveLength(24);
    for (const sample of samples)
      expect(sample).toMatchObject({ status: 201, algorithm: 'GENETIC', feasible: true });
    expect(p95Ms).toBeLessThan(3000);
  }, 120000);

it('generates with Redis offline and still enforces ten attempts in memory', async () => {
  const offline = createRedisClient('redis://127.0.0.1:1', {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    commandTimeout: 20,
  });
  try {
    const { app, data, token } = httpFixture({ redisClient: offline });
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(201);
    for (let i = 0; i < 9; i++)
      await request(app)
        .post('/api/v1/meal-plans/generate')
        .auth(token, { type: 'bearer' })
        .send({})
        .expect(400);
    await request(app)
      .post('/api/v1/meal-plans/generate')
      .auth(token, { type: 'bearer' })
      .send({ weekStart: data.weekStart })
      .expect(429);
  } finally {
    offline.disconnect();
  }
});

it('invalidates selected user caches from Streams and clears all menu-dependent caches after menu.updated', async () => {
  const user = randomUUID();
  const otherUser = randomUUID();
  const key = `recommendations:pool:${poolUserScope(user)}:integration`;
  const other = `recommendations:pool:${poolUserScope(otherUser)}:integration`;
  const pref = `recommendations:preference:${user}:integration`;
  const consumer = createCacheInvalidator(redis, randomUUID());
  await consumer(); // consume existing test events before placing the probe keys
  await redis.mset(key, 'one', other, 'two', pref, 'vector');
  const publish = async (type: 'menu.updated' | 'user.profile.updated', payload: object) =>
    redis.xadd(
      `events:${type}`,
      '*',
      'event',
      JSON.stringify({
        eventId: randomUUID(),
        type,
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        producer: 'integration',
        payload,
      }),
    );
  await publish('user.profile.updated', { userId: user, profileVersion: 2 });
  await consumer();
  expect(await redis.mget(key, pref, other)).toEqual([null, null, 'two']);
  await publish('menu.updated', { menuVersion: 8 });
  await consumer();
  expect(await redis.get(other)).toBeNull();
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

it('accepts a current plan, validates its order offer and projects order.created idempotently', async () => {
  const { app, data, token } = httpFixture();
  data.weekStart = new Date().toISOString().slice(0, 10);
  await request(app).get('/api/v1/meal-plans/current').auth(token, { type: 'bearer' }).expect(404);
  const created = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const id = created.body.data.id;
  await request(app)
    .post(`/internal/meal-plans/${id}/validate-order`)
    .set('X-Service-Token', config.serviceToken)
    .send({ userId: data.userId })
    .expect(409);
  await request(app)
    .patch(`/api/v1/meal-plans/${id}/accept`)
    .auth(token, { type: 'bearer' })
    .expect(200);
  await request(app)
    .patch(`/api/v1/meal-plans/${id}/accept`)
    .auth(token, { type: 'bearer' })
    .expect(409);
  const current = await request(app)
    .get('/api/v1/meal-plans/current')
    .auth(token, { type: 'bearer' })
    .expect(200);
  expect(current.body.data.id).toBe(id);
  const verified = await request(app)
    .post(`/internal/meal-plans/${id}/validate-order`)
    .set('X-Service-Token', config.serviceToken)
    .send({ userId: data.userId })
    .expect(200);
  expect(verified.body.data.evaluation.totalCost).toBe(35000);
  const event = {
    eventId: randomUUID(),
    type: 'order.created',
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId: randomUUID(),
    producer: 'orders-service',
    payload: {
      mealPlanId: id,
      userId: data.userId,
      orderId: randomUUID(),
      amount: 35000,
      currency: 'PLN',
    },
  };
  await redis.xadd('events:order.created', '*', 'event', JSON.stringify(event));
  await createOrderProjector(db, redis, randomUUID(), (error) => {
    throw error;
  })();
  await applyOrderCreated(db, event);
  expect((await db.mealPlan.findUniqueOrThrow({ where: { id } })).status).toBe('ORDERED');
  expect(await db.processedEvent.count({ where: { eventId: event.eventId } })).toBe(1);
  await request(app).delete(`/api/v1/meal-plans/${id}`).auth(token, { type: 'bearer' }).expect(409);
});

it('refuses acceptance/order validation after a profile or offer change without changing the snapshot price', async () => {
  const { app, data, token } = httpFixture();
  const created = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const id = created.body.data.id;
  data.profileVersion++;
  const stale = await request(app)
    .patch(`/api/v1/meal-plans/${id}/accept`)
    .auth(token, { type: 'bearer' })
    .expect(409);
  expect(stale.body.error.code).toBe('PLAN_STALE');
  data.profileVersion--;
  await request(app)
    .patch(`/api/v1/meal-plans/${id}/accept`)
    .auth(token, { type: 'bearer' })
    .expect(200);
  const selectedId = created.body.data.days[0].items[0].mealId;
  const selectedMeal = data.candidate.days
    .flatMap((day) => day.items)
    .find((item) => item.meal.id === selectedId)!.meal;
  selectedMeal.pricePln++;
  const changed = await request(app)
    .post(`/internal/meal-plans/${id}/validate-order`)
    .set('X-Service-Token', config.serviceToken)
    .send({ userId: data.userId })
    .expect(409);
  expect(changed.body.error.code).toBe('PLAN_STALE');
  expect((await db.mealPlan.findUniqueOrThrow({ where: { id } })).totalCostPln).toBe(35000);
});

it('archives old plans without deleting their readable history', async () => {
  const data = input();
  data.weekStart = '2020-01-01';
  const saved = await saveGeneratedPlan(db, data);
  await archiveOldPlans(db);
  const stored = await getOwnedPlan(db, saved.id, data.userId);
  expect(stored.status).toBe('ARCHIVED');
  expect(stored.days).toHaveLength(7);
  await expect(deleteDraftPlan(db, saved.id, data.userId)).rejects.toMatchObject({
    statusCode: 409,
  });
});

it('refuses acceptance of a corrupted or incomplete saved plan with 422', async () => {
  const { app, data, token } = httpFixture();
  const created = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const id = created.body.data.id;
  const plan = await getOwnedPlan(db, id, data.userId);
  await db.mealPlanItem.delete({ where: { id: plan.days[0].items[0].id } });
  const response = await request(app)
    .patch(`/api/v1/meal-plans/${id}/accept`)
    .auth(token, { type: 'bearer' })
    .expect(422);
  expect(response.body.error.code).toBe('INVALID_MEAL_PLAN');
});

it('explains plan metrics independently of Groq and rejects invented numerical values in a narrative', async () => {
  const data = input();
  const saved = await saveGeneratedPlan(db, data);
  const deterministic = explainStoredPlan(saved);
  expect(deterministic.totalCostPln).toBe(saved.totalCostPln);
  expect(deterministic.calorieMape).toBeCloseTo(Number(saved.calorieDeviationPct), 4);
  expect(deterministic.macroMape).toBeCloseTo(Number(saved.macroDeviationPct), 4);
  expect(deterministic.uniqueMeals).toBe(35);
  expect(deterministic.days[0].calorieTargetPct).toBe(100);
  let calls = 0;
  const narrativeProvider = {
    async complete() {
      calls++;
      return {
        text: JSON.stringify({ day: 2, topics: ['BUDGET', 'VARIETY', 'MACROS', 'CALORIES'] }),
        tokensUsed: 10,
        latencyMs: 1,
        model: 'test',
      };
    },
  };
  const first = await narratePlan(deterministic, narrativeProvider, redis);
  expect(first).toMatch(/^Jadłospis kosztuje 350,00\s*zł przy budżecie 700,00\s*zł/);
  expect(first).toContain(
    'W dniu 2 w jadłospisie jest 100 g białka, 250 g węglowodanów i 50 g tłuszczu.',
  );
  expect(first).toMatch(/Dzień 2 obejmuje 2\s?000 kcal/);
  expect(await narratePlan(deterministic, narrativeProvider, redis)).toBe(first);
  expect(calls).toBe(1);
  for (const text of [
    'Zalecane kalorie to 99999.',
    'W jadłospisie jest dwieście gramów białka.',
    'Plan zawiera 350 g tłuszczu.',
    JSON.stringify({
      day: 2,
      topics: ['BUDGET', 'VARIETY', 'MACROS', 'CALORIES'],
      proteinG: 99999,
    }),
    JSON.stringify({ day: 0, topics: ['BUDGET', 'VARIETY', 'MACROS', 'CALORIES'] }),
    JSON.stringify({ day: 2, topics: ['BUDGET', 'BUDGET', 'MACROS', 'CALORIES'] }),
  ]) {
    const bad = {
      async complete() {
        return { text, tokensUsed: 10, latencyMs: 1, model: 'test' };
      },
    };
    await expect(narratePlan(deterministic, bad)).rejects.toMatchObject({ statusCode: 503 });
  }
});

it('serves a deterministic explanation over HTTP without a provider and requires acceptance for narrative processing', async () => {
  const { app, data, token } = httpFixture();
  const response = await request(app)
    .post('/api/v1/meal-plans/generate')
    .auth(token, { type: 'bearer' })
    .send({ weekStart: data.weekStart })
    .expect(201);
  const url = `/api/v1/meal-plans/${response.body.data.id}/explanation`;
  const explanation = await request(app).get(url).auth(token, { type: 'bearer' }).expect(200);
  expect(explanation.body.data.narrative).toBeNull();
  expect(explanation.body.data.deterministic.totalCostPln).toBe(35000);
  expect(explanation.body.data.deterministic.rejectedMeals).toEqual([]);
  await request(app).get(`${url}?narrative=true`).auth(token, { type: 'bearer' }).expect(400);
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

it('denies every foreign plan operation and linked AI conversation before changing state', async () => {
  const { app, data } = httpFixture();
  const plan = await saveGeneratedPlan(db, data);
  const eventsBefore = await db.outboxEvent.count({ where: { aggregateId: plan.id } });
  for (const role of ['CLIENT', 'COURIER', 'ADMIN']) {
    const outsider = randomUUID();
    const access = issueAccessToken({ id: outsider, role: role }, config.jwtSecret);
    await request(app)
      .get(`/api/v1/meal-plans/${plan.id}`)
      .auth(access, { type: 'bearer' })
      .expect(403);
    await request(app)
      .get(`/api/v1/meal-plans/${plan.id}/explanation`)
      .auth(access, { type: 'bearer' })
      .expect(403);
    await request(app)
      .patch(`/api/v1/meal-plans/${plan.id}/accept`)
      .auth(access, { type: 'bearer' })
      .expect(403);
    await request(app)
      .delete(`/api/v1/meal-plans/${plan.id}`)
      .auth(access, { type: 'bearer' })
      .expect(403);
    await request(app)
      .post('/api/v1/ai/conversations')
      .auth(access, { type: 'bearer' })
      .send({ externalProcessingAccepted: true, mealPlanId: plan.id })
      .expect(403);
    await request(app)
      .get(`/internal/meal-plans/${plan.id}`)
      .auth(access, { type: 'bearer' })
      .expect(403);
    await request(app)
      .post(`/internal/meal-plans/${plan.id}/validate-order`)
      .auth(access, { type: 'bearer' })
      .send({ userId: outsider })
      .expect(403);
    await request(app)
      .post(`/internal/meal-plans/${plan.id}/validate-order`)
      .set('X-Service-Token', config.serviceToken)
      .send({ userId: outsider })
      .expect(403);
  }
  expect((await db.mealPlan.findUniqueOrThrow({ where: { id: plan.id } })).status).toBe('DRAFT');
  expect(await db.outboxEvent.count({ where: { aggregateId: plan.id } })).toBe(eventsBefore);
});

it('requires authentication before listing stored plans', async () => {
  const { app } = httpFixture();
  await request(app).get('/api/v1/meal-plans').expect(401);
});
