import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { benchmarkDatabaseUrl } from '../../../scripts/benchmark-database.ts';
import { benchmarkPgPool } from '../src/benchmark/storage.ts';
import { createRecommendationsDatabase } from '../src/database.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { MEAL_SLOTS } from '../src/domain/types.ts';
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
  await db.$disconnect();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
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
