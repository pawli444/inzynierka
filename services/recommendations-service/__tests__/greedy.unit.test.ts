import {
  DEFAULT_OPTIMIZER_RULES,
  GreedyOptimizer,
  SLOT_CALORIE_SHARES,
  type CandidateMeal,
  type MealCategory,
  type OptimizationProfile,
  type Optimizer,
} from '../src/index.ts';

const profile: OptimizationProfile = {
  targetCalories: 2000,
  targetProteinG: 100,
  targetCarbsG: 250,
  targetFatG: 50,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};

const categoryNutrition: Record<
  MealCategory,
  Pick<CandidateMeal, 'calories' | 'proteinG' | 'carbsG' | 'fatG'>
> = {
  BREAKFAST: { calories: 500, proteinG: 25, carbsG: 62.5, fatG: 12.5 },
  SECOND_BREAKFAST: { calories: 300, proteinG: 15, carbsG: 37.5, fatG: 7.5 },
  LUNCH: { calories: 600, proteinG: 30, carbsG: 75, fatG: 15 },
  SNACK: { calories: 200, proteinG: 10, carbsG: 25, fatG: 5 },
  DINNER: { calories: 400, proteinG: 20, carbsG: 50, fatG: 10 },
};

function feasiblePool(allergens: string[] = []): CandidateMeal[] {
  return DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
    Array.from({ length: 4 }, (_, index) => ({
      id: `${category}-${index + 1}`,
      name: `${category} ${index + 1}`,
      category,
      pricePln: 1000,
      ...categoryNutrition[category],
      allergenCodes: allergens,
      isAvailable: true,
    })),
  );
}

describe('GreedyOptimizer', () => {
  const optimizer: Optimizer = new GreedyOptimizer();

  it('implements the common interface and returns a feasible 7 × 5 plan under 50 ms', async () => {
    const result = await optimizer.solve(profile, feasiblePool());
    expect(result).toMatchObject({
      algorithm: 'GREEDY',
      status: 'FEASIBLE',
      feasible: true,
    });
    expect(result.solveTimeMs).toBeLessThan(50);
    expect(result.plan?.days).toHaveLength(7);
    expect(result.plan?.days.every(({ items }) => items.length === 5)).toBe(true);
    expect(result.evaluation?.constraintViolations).toEqual([]);
  });

  it('uses the documented calorie split while adapting the remaining daily target', async () => {
    const result = await optimizer.solve(profile, feasiblePool());
    const firstDay = result.plan!.days[0];
    for (const item of firstDay.items) {
      expect(item.meal.calories).toBe(profile.targetCalories * SLOT_CALORIE_SHARES[item.slot]);
    }
  });

  it('reports insufficient meals when hard allergen filtering empties a category', async () => {
    const pool = feasiblePool();
    for (const meal of pool) if (meal.category === 'LUNCH') meal.allergenCodes = ['MILK'];
    const result = await optimizer.solve({ ...profile, excludedAllergens: ['MILK'] }, pool);
    expect(result).toMatchObject({
      status: 'INSUFFICIENT_MEALS',
      feasible: false,
      plan: null,
      evaluation: null,
    });
  });

  it('reports exhaustion when the weekly repeat limit cannot cover seven days', async () => {
    const tooSmall = feasiblePool().filter(({ id }) => id.endsWith('-1'));
    const result = await optimizer.solve(profile, tooSmall);
    expect(result.status).toBe('INSUFFICIENT_MEALS');
    expect(result.message).toContain('repeat limit');
  });

  it('rejects a complete greedy candidate that fails the independent evaluator', async () => {
    const noProtein = feasiblePool().map((meal) => ({ ...meal, proteinG: 0 }));
    const result = await optimizer.solve(profile, noProtein);
    expect(result).toMatchObject({
      status: 'NO_FEASIBLE_PLAN',
      feasible: false,
      plan: null,
    });
    expect(result.evaluation?.constraintViolations).toEqual(
      expect.arrayContaining([expect.objectContaining({ constraint: 'C4' })]),
    );
  });

  it('never returns an excluded allergen across 200 deterministic profiles', async () => {
    const allergens = ['MILK', 'GLUTEN', 'NUTS', 'SOY', 'EGGS'];
    for (let index = 0; index < 200; index += 1) {
      const excluded = allergens[index % allergens.length];
      const safe = feasiblePool();
      const forbidden = feasiblePool([excluded]).map((meal) => ({
        ...meal,
        id: `forbidden-${index}-${meal.id}`,
        calories: meal.calories - 1,
      }));
      const result = await optimizer.solve({ ...profile, excludedAllergens: [excluded] }, [
        ...forbidden,
        ...safe,
      ]);
      expect(result.feasible).toBe(true);
      expect(
        result.plan?.days.some(({ items }) =>
          items.some(({ meal }) => meal.allergenCodes.includes(excluded)),
        ),
      ).toBe(false);
    }
  });
});
