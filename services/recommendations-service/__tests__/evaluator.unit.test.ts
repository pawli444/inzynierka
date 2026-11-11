import {
  DEFAULT_OPTIMIZER_RULES,
  evaluatePlan,
  loadOptimizerRules,
  type MealCategory,
  type MealPlanCandidate,
  type OptimizationProfile,
} from '../src/evaluation/index.ts';

const profile: OptimizationProfile = {
  targetCalories: 2000,
  targetProteinG: 100,
  targetCarbsG: 250,
  targetFatG: 50,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};

function perfectPlan(): MealPlanCandidate {
  return {
    days: Array.from({ length: 7 }, (_, dayIndex) => ({
      day: dayIndex + 1,
      items: DEFAULT_OPTIMIZER_RULES.slots.map((slot, slotIndex) => ({
        slot,
        meal: {
          id: `meal-${dayIndex + 1}-${slotIndex + 1}`,
          name: `Meal ${dayIndex + 1}-${slotIndex + 1}`,
          category: slot,
          pricePln: 1000,
          calories: 400,
          proteinG: 20,
          carbsG: 50,
          fatG: 10,
          allergenCodes: [],
        },
      })),
    })),
  };
}

const clone = (plan: MealPlanCandidate) => structuredClone(plan);
const codes = (plan: MealPlanCandidate) =>
  evaluatePlan(plan, profile).constraintViolations.map(({ code }) => code);

describe('evaluatePlan objective and metrics', () => {
  it('scores an ideal nutrition plan only by normalized cost', () => {
    const result = evaluatePlan(perfectPlan(), profile);
    expect(result.feasible).toBe(true);
    expect(result.calorieMape).toBe(0);
    expect(result.macroMape).toBe(0);
    expect(result.totalCost).toBe(35_000);
    expect(result.objectiveValue).toBeCloseTo(
      DEFAULT_OPTIMIZER_RULES.weights.cost * (35_000 / 70_000),
      12,
    );
    expect(result.diversityScore).toBe(1);
    expect(result.diversityEntropy).toBeCloseTo(Math.log(35), 12);
    expect(result.normalizedDiversityEntropy).toBeCloseTo(1, 12);
  });

  it('gives a cheaper equally nutritious feasible plan a lower objective', () => {
    const expensive = perfectPlan();
    const cheap = clone(expensive);
    for (const day of cheap.days) for (const item of day.items) item.meal.pricePln = 500;
    const expensiveResult = evaluatePlan(expensive, profile);
    const cheapResult = evaluatePlan(cheap, profile);
    expect(cheapResult.feasible).toBe(true);
    expect(cheapResult.objectiveValue).toBeLessThan(expensiveResult.objectiveValue);
    // Frozen cost weight 0.10 × budget fraction 0.25.
    expect(cheapResult.objectiveValue).toBeCloseTo(0.025, 12);
  });

  it('calculates calorie and three-macro MAPE by hand', () => {
    const plan = perfectPlan();
    for (const day of plan.days) {
      for (const item of day.items) {
        item.meal.calories = 360;
        item.meal.proteinG = 18;
        item.meal.carbsG = 40;
        item.meal.fatG = 11;
      }
    }
    const result = evaluatePlan(plan, profile);
    expect(result.calorieMape).toBeCloseTo(10, 12);
    expect(result.macroMape).toBeCloseTo((10 + 20 + 10) / 3, 12);
    // Frozen weights: 0.45×0.10 + 0.10×0.50 + 0.45×((0.10+0.20+0.10)/3).
    expect(result.objectiveValue).toBeCloseTo(0.155, 12);
  });

  it('does not mutate its plan, profile, or rules inputs', () => {
    const plan = perfectPlan();
    const beforePlan = clone(plan);
    const beforeProfile = structuredClone(profile);
    const rules = structuredClone(DEFAULT_OPTIMIZER_RULES);
    const beforeRules = structuredClone(rules);
    evaluatePlan(plan, profile, rules);
    expect(plan).toEqual(beforePlan);
    expect(profile).toEqual(beforeProfile);
    expect(rules).toEqual(beforeRules);
  });

  it('defines diversity for empty and one-slot candidates', () => {
    const oneDayRules = {
      ...DEFAULT_OPTIMIZER_RULES,
      days: 1,
      slots: ['BREAKFAST'] as const,
    };
    const oneMeal = perfectPlan().days[0].items[0].meal;
    const oneSlot = evaluatePlan(
      { days: [{ day: 1, items: [{ slot: 'BREAKFAST', meal: oneMeal }] }] },
      profile,
      oneDayRules,
    );
    expect(oneSlot).toMatchObject({
      totalSlots: 1,
      uniqueMeals: 1,
      diversityScore: 1,
      diversityEntropy: 0,
      normalizedDiversityEntropy: 1,
    });
    const empty = evaluatePlan({ days: [] }, profile, oneDayRules);
    expect(empty).toMatchObject({
      totalSlots: 0,
      uniqueMeals: 0,
      diversityScore: 0,
      diversityEntropy: 0,
      normalizedDiversityEntropy: 0,
    });
  });
});

describe('evaluatePlan constraints C1-C9', () => {
  it('marks an excluded allergen as C6 and makes the plan infeasible', () => {
    const plan = perfectPlan();
    plan.days[0].items[0].meal.allergenCodes = ['MILK', 'NUTS'];
    const result = evaluatePlan(plan, { ...profile, excludedAllergens: ['MILK'] });
    expect(result.feasible).toBe(false);
    expect(result.constraintViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ constraint: 'C6', code: 'EXCLUDED_ALLERGEN', magnitude: 1 }),
      ]),
    );
  });

  it('reports both sides of the C3 calorie corridor', () => {
    const below = perfectPlan();
    const above = perfectPlan();
    for (const item of below.days[0].items) item.meal.calories = 350;
    for (const item of above.days[0].items) item.meal.calories = 450;
    expect(codes(below)).toContain('CALORIES_BELOW_MINIMUM');
    expect(codes(above)).toContain('CALORIES_ABOVE_MAXIMUM');
  });

  it('reports C4 protein and C5 fat violations independently', () => {
    const plan = perfectPlan();
    for (const item of plan.days[2].items) {
      item.meal.proteinG = 10;
      item.meal.fatG = 20;
    }
    const result = evaluatePlan(plan, profile);
    expect(result.constraintViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ constraint: 'C4', code: 'PROTEIN_BELOW_MINIMUM' }),
        expect.objectContaining({ constraint: 'C5', code: 'FAT_ABOVE_MAXIMUM' }),
      ]),
    );
  });

  it('reports C1 for a missing slot and a meal in the wrong category', () => {
    const plan = perfectPlan();
    plan.days[0].items.pop();
    plan.days[1].items[0].meal.category = 'DINNER';
    const result = evaluatePlan(plan, profile);
    expect(result.constraintViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ constraint: 'C1', code: 'SLOT_CARDINALITY' }),
        expect.objectContaining({ constraint: 'C1', code: 'WRONG_CATEGORY' }),
      ]),
    );
  });

  it('reports C7 weekly repetition and C8 repetition inside one day', () => {
    const plan = perfectPlan();
    const sharedId = plan.days[0].items[0].meal.id;
    plan.days[0].items[1].meal.id = sharedId;
    plan.days[1].items[0].meal.id = sharedId;
    const result = evaluatePlan(plan, profile);
    expect(result.constraintViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ constraint: 'C7', code: 'WEEKLY_REPEAT_LIMIT' }),
        expect.objectContaining({ constraint: 'C8', code: 'DAILY_REPEAT' }),
      ]),
    );
    expect(result.uniqueMeals).toBe(33);
    expect(result.diversityScore).toBeCloseTo(33 / 35, 12);
  });

  it('reports C9 with a normalized budget excess', () => {
    const result = evaluatePlan(perfectPlan(), { ...profile, weeklyBudgetPln: 28_000 });
    const violation = result.constraintViolations.find(({ constraint }) => constraint === 'C9');
    expect(violation).toMatchObject({ code: 'WEEKLY_BUDGET_EXCEEDED', actual: 35_000 });
    expect(violation?.magnitude).toBeCloseTo(0.25, 12);
  });

  it('reports missing and duplicate days without throwing', () => {
    const plan = perfectPlan();
    plan.days.pop();
    plan.days.push(structuredClone(plan.days[0]));
    const result = evaluatePlan(plan, profile);
    expect(result.feasible).toBe(false);
    expect(result.constraintViolations.map(({ code }) => code)).toEqual(
      expect.arrayContaining(['DUPLICATE_DAY', 'DAY_COUNT']),
    );
  });

  it('reports out-of-range days and unknown runtime slot values', () => {
    const plan = perfectPlan();
    plan.days[0].day = 8;
    plan.days[1].items[0].slot = 'BRUNCH' as unknown as MealCategory;
    const result = evaluatePlan(plan, profile);
    expect(result.constraintViolations.map(({ code }) => code)).toEqual(
      expect.arrayContaining(['INVALID_DAY', 'UNKNOWN_SLOT', 'DAY_COUNT']),
    );
  });
});

describe('optimizer rule configuration', () => {
  it('loads calibrated weights and hard-constraint factors from env', () => {
    const rules = loadOptimizerRules({
      OBJECTIVE_WEIGHT_CALORIES: '0.45',
      OBJECTIVE_WEIGHT_COST: '0.10',
      OBJECTIVE_WEIGHT_MACROS: '0.45',
      CALORIE_TOLERANCE_PCT: '3',
      MINIMUM_PROTEIN_FACTOR: '0.9',
      MAXIMUM_FAT_FACTOR: '1.1',
      MAX_MEAL_REPEATS: '3',
    });
    expect(rules).toMatchObject({
      calorieTolerance: 0.03,
      minimumProteinFactor: 0.9,
      maximumFatFactor: 1.1,
      maximumMealRepeats: 3,
      weights: { calories: 0.45, cost: 0.1, macros: 0.45 },
    });
  });

  it('rejects non-positive targets and invalid weight configurations', () => {
    expect(() => evaluatePlan(perfectPlan(), { ...profile, targetCalories: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      loadOptimizerRules({
        OBJECTIVE_WEIGHT_CALORIES: '0.5',
        OBJECTIVE_WEIGHT_COST: '0.5',
        OBJECTIVE_WEIGHT_MACROS: '0.5',
      }),
    ).toThrow('sum to 1');
    expect(() => loadOptimizerRules({ MAX_MEAL_REPEATS: '1.5' })).toThrow('integer');
    expect(() => loadOptimizerRules({ CALORIE_TOLERANCE_PCT: 'invalid' })).toThrow(
      'must be a number',
    );
    expect(loadOptimizerRules({})).toMatchObject(DEFAULT_OPTIMIZER_RULES);
    expect(loadOptimizerRules()).toMatchObject(DEFAULT_OPTIMIZER_RULES);
  });

  it('rejects malformed evaluator rules before evaluating a plan', () => {
    expect(() =>
      evaluatePlan(perfectPlan(), profile, { ...DEFAULT_OPTIMIZER_RULES, days: 0 }),
    ).toThrow('rules.days');
    expect(() =>
      evaluatePlan(perfectPlan(), profile, { ...DEFAULT_OPTIMIZER_RULES, slots: [] }),
    ).toThrow('slots');
    expect(() =>
      evaluatePlan(perfectPlan(), profile, {
        ...DEFAULT_OPTIMIZER_RULES,
        calorieTolerance: -1,
      }),
    ).toThrow('invalid constraint');
    expect(() =>
      evaluatePlan(perfectPlan(), profile, {
        ...DEFAULT_OPTIMIZER_RULES,
        weights: { calories: 0.5, cost: -0.1, macros: 0.6 },
      }),
    ).toThrow('weights');
  });
});
