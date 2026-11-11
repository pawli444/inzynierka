import { diagnoseMealPool } from '../src/plans/diagnostics.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import type { CandidateMeal, OptimizationProfile } from '../src/domain/types.ts';

const profile: OptimizationProfile = {
  targetCalories: 2200,
  targetProteinG: 100,
  targetCarbsG: 250,
  targetFatG: 70,
  weeklyBudgetPln: 70000,
  excludedAllergens: [],
};
function pool(): CandidateMeal[] {
  return DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
    Array.from({ length: 4 }, (_, index) => ({
      id: `${category}-${index}`,
      name: 'Meal',
      category,
      pricePln: 800,
      calories: 440,
      proteinG: 20,
      carbsG: 55,
      fatG: 14,
      allergenCodes: [],
    })),
  );
}

it('proves a budget of 100 PLN insufficient for 35 meals at 8 PLN and gives a lower bound', () => {
  expect(() =>
    diagnoseMealPool(pool(), { ...profile, weeklyBudgetPln: 10000 }, DEFAULT_OPTIMIZER_RULES),
  ).toThrow(
    expect.objectContaining({
      statusCode: 422,
      code: 'BUDGET_TOO_LOW',
      details: expect.objectContaining({ minimumBudgetPln: 28000 }),
    }),
  );
});

it('accounts for weekly repeats instead of assuming the cheapest meal can be reused seven times', () => {
  const meals = pool().map((meal, index) => ({ ...meal, pricePln: 800 + (index % 4) * 100 }));
  expect(() =>
    diagnoseMealPool(meals, { ...profile, weeklyBudgetPln: 28000 }, DEFAULT_OPTIMIZER_RULES),
  ).toThrow(
    expect.objectContaining({
      code: 'BUDGET_TOO_LOW',
      details: expect.objectContaining({ minimumBudgetPln: 32500 }),
    }),
  );
});

it('reports category shortage after removing excluded allergens', () => {
  const meals = pool().map((meal) => ({
    ...meal,
    allergenCodes: meal.category === 'LUNCH' ? ['MILK'] : [],
  }));
  expect(() =>
    diagnoseMealPool(meals, { ...profile, excludedAllergens: ['MILK'] }, DEFAULT_OPTIMIZER_RULES),
  ).toThrow(expect.objectContaining({ code: 'INSUFFICIENT_MEALS' }));
});

it('detects both sides of the calorie corridor without changing profile or rules', () => {
  const before = structuredClone(profile);
  for (const calories of [100, 1000]) {
    expect(() =>
      diagnoseMealPool(
        pool().map((meal) => ({ ...meal, calories })),
        profile,
        DEFAULT_OPTIMIZER_RULES,
      ),
    ).toThrow(expect.objectContaining({ code: 'CALORIE_TARGET_UNREACHABLE' }));
  }
  expect(profile).toEqual(before);
});

it('does not claim infeasibility just because these simple necessary conditions are satisfied', () => {
  expect(() => diagnoseMealPool(pool(), profile, DEFAULT_OPTIMIZER_RULES)).not.toThrow();
});
