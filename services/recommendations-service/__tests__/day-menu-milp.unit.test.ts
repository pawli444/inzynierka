import { DayMenuMilpOptimizer } from '../src/optimizers/day-menu-milp.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { evaluatePlan } from '../src/evaluation/evaluate-plan.ts';
import { selectMealPool } from '../src/filtering/content-based.ts';
import { optimizeWithCascade } from '../src/optimizers/strategy.ts';
import type { CandidateMeal } from '../src/domain/types.ts';

const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 2, slots: ['LUNCH'] as const };
const profile = {
  targetCalories: 500,
  targetProteinG: 30,
  targetCarbsG: 60,
  targetFatG: 15,
  weeklyBudgetPln: 100,
  excludedAllergens: ['MILK'],
  requiredDietTags: ['VEGAN'],
  dislikedIngredientCodes: ['lemon'],
};
const base: CandidateMeal = {
  id: 'a',
  name: 'A',
  category: 'LUNCH',
  calories: 504,
  proteinG: 31,
  carbsG: 62,
  fatG: 16,
  pricePln: 40,
  allergenCodes: [],
  dietTags: ['VEGAN'],
};
const meals: CandidateMeal[] = [
  base,
  { ...base, id: 'b', pricePln: 60 },
  { ...base, id: 'allergen', allergenCodes: ['MILK'], pricePln: 1 },
  { ...base, id: 'unavailable', isAvailable: false, pricePln: 1 },
  { ...base, id: 'tag', dietTags: [], pricePln: 1 },
  { ...base, id: 'ingredient', ingredientCodes: ['lemon'], pricePln: 1 },
];
const options = { rules, seed: 'test' };

it('returns a feasible weekly solution with matching objective, including a day above the average budget', async () => {
  const result = await new DayMenuMilpOptimizer().solve(profile, meals, options);
  expect(result.status).toBe('FEASIBLE');
  expect(result.plan?.days.flatMap((day) => day.items.map(({ meal }) => meal.id)).sort()).toEqual([
    'a',
    'b',
  ]);
  const evaluated = evaluatePlan(result.plan!, profile, rules);
  expect(evaluated.feasible).toBe(true);
  expect(result.diagnostics?.rawObjective).toBeCloseTo(evaluated.objectiveValue, 12);
});

it('retries the assignment model for a feasible week requiring the same whole menu twice', async () => {
  const selection = selectMealPool([base], profile, { ...options, poolVersion: 1 });
  const result = await optimizeWithCascade(profile, selection, {
    ...options,
    configuredStrategy: 'milp',
    tryDayMenuMilp: true,
  });
  expect(result.attempts).toMatchObject([
    { modelVariant: 'SAMPLED_DAY_MENUS_V1', status: 'NO_FEASIBLE_PLAN', pool: 'FULL' },
    { modelVariant: 'ASSIGNMENT', status: 'OPTIMAL', pool: 'FULL' },
  ]);
  expect(result.result.evaluation?.feasible).toBe(true);
});

it('does not claim infeasibility when sampled menus cannot meet the weekly budget', async () => {
  const result = await new DayMenuMilpOptimizer().solve(
    { ...profile, weeklyBudgetPln: 99 },
    meals,
    options,
  );
  expect(result).toMatchObject({ status: 'NO_FEASIBLE_PLAN', feasible: false, plan: null });
});

it('observes the shared hard deadline during menu sampling', async () => {
  const result = await new DayMenuMilpOptimizer().solve(profile, meals, {
    ...options,
    hardTimeoutMs: 0,
  });
  expect(result).toMatchObject({ status: 'TIMEOUT', feasible: false, plan: null });
});

it.each([
  [1, 'TIMEOUT'],
  [4, 'NO_FEASIBLE_PLAN'],
] as const)(
  'maps native GLPK status %i to %s for the restricted model',
  async (status, expected) => {
    let workerCalls = 0;
    const optimizer = new DayMenuMilpOptimizer({
      runWorker: async () => {
        workerCalls++;
        return {
          watchdogTimedOut: false,
          result: { name: 'restricted', time: 0.4, result: { status, z: 0, vars: {} } },
        };
      },
    });
    const result = await optimizer.solve(profile, meals, options);
    expect(workerCalls).toBe(1);
    expect(result).toMatchObject({ status: expected, feasible: false, plan: null });
  },
);
