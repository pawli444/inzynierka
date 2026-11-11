import { cachedMealPool, poolCacheKey, type PoolCacheInput } from '../src/plans/pool-cache.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';

function input(): PoolCacheInput {
  return {
    userId: 'test-user',
    profileVersion: 1,
    menuVersion: 1,
    seed: 'fixed',
    rules: structuredClone(DEFAULT_OPTIMIZER_RULES),
    profile: {
      targetCalories: 2200,
      targetProteinG: 100,
      targetCarbsG: 250,
      targetFatG: 70,
      weeklyBudgetPln: 70000,
      excludedAllergens: [],
    },
    meals: DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
      Array.from({ length: 4 }, (_, i) => ({
        id: `${category}-${i}`,
        name: 'Meal',
        category,
        calories: 440,
        pricePln: 800,
        proteinG: 20,
        carbsG: 55,
        fatG: 14,
        allergenCodes: [],
      })),
    ),
  };
}

it('uses a 30-minute TTL and restores canonical meals on a cache hit', async () => {
  const values = new Map<string, string>();
  const ttl: number[] = [];
  const cache = {
    async get(key: string) {
      return values.get(key) ?? null;
    },
    async set(key: string, value: string, _mode: 'EX', seconds: number) {
      values.set(key, value);
      ttl.push(seconds);
    },
  };
  const data = input();
  const first = await cachedMealPool(data, cache);
  const events: string[] = [];
  const changedMeals = structuredClone(data);
  changedMeals.meals[0].pricePln = 999;
  const second = await cachedMealPool(changedMeals, cache, (event) => events.push(event));
  expect(events).toEqual(['hit']);
  expect(ttl).toEqual([1800, 1800]); // preference vector and selected pool
  expect(second.meals.map((meal) => meal.id)).toEqual(first.meals.map((meal) => meal.id));
  expect(second.meals.find((meal) => meal.id === data.meals[0].id)?.pricePln).toBe(999);
});

it('separates new menu/profile versions, restrictions, rules and seeds', () => {
  const original = input();
  for (const variant of [
    { ...original, profileVersion: 2 },
    { ...original, menuVersion: 2 },
    { ...original, seed: 'new' },
    { ...original, profile: { ...original.profile, excludedAllergens: ['MILK'] } },
    { ...original, rules: { ...original.rules, calorieTolerance: 0.03 } },
  ])
    expect(poolCacheKey(variant)).not.toBe(poolCacheKey(original));
});

it('continues without cache when Redis is unavailable or the value is corrupt', async () => {
  const data = input();
  const offline = {
    async get() {
      throw new Error('Redis offline');
    },
    async set() {
      throw new Error('Redis offline');
    },
  };
  const broken = {
    async get() {
      return '{invalid';
    },
    async set() {},
  };
  expect((await cachedMealPool(data, offline)).status).toBe('READY');
  expect((await cachedMealPool(data, broken)).status).toBe('READY');
});
