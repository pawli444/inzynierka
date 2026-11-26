import {
  DEFAULT_OPTIMIZER_RULES,
  MilpOptimizer,
  buildMilpModel,
  prepareMilpMealPool,
  proveSimpleInfeasibility,
  solveMilpInWorker,
  type CandidateMeal,
  type MealCategory,
  type OptimizationProfile,
  type OptimizerRules,
} from '../src/index.ts';
import { solveHybrid } from '../src/benchmark/hybrid.ts';

const compactRules: OptimizerRules = {
  ...DEFAULT_OPTIMIZER_RULES,
  days: 2,
  slots: ['BREAKFAST'] as const,
  calorieTolerance: 0.01,
  maximumMealRepeats: 2,
};

const compactProfile: OptimizationProfile = {
  targetCalories: 600,
  targetProteinG: 30,
  targetCarbsG: 75,
  targetFatG: 20,
  weeklyBudgetPln: 10_000,
  excludedAllergens: [],
};

const compactPool: CandidateMeal[] = [
  {
    id: 'exact-cheap',
    name: 'Exact cheap',
    category: 'BREAKFAST',
    pricePln: 700,
    calories: 600,
    proteinG: 30,
    carbsG: 75,
    fatG: 20,
    allergenCodes: [],
  },
  {
    id: 'exact-expensive',
    name: 'Exact expensive',
    category: 'BREAKFAST',
    pricePln: 1_400,
    calories: 600,
    proteinG: 30,
    carbsG: 75,
    fatG: 20,
    allergenCodes: [],
  },
  {
    id: 'too-small',
    name: 'Too small',
    category: 'BREAKFAST',
    pricePln: 1,
    calories: 400,
    proteinG: 20,
    carbsG: 50,
    fatG: 10,
    allergenCodes: [],
  },
];

function scenarioEightPool(): CandidateMeal[] {
  const calories: Record<MealCategory, number> = {
    BREAKFAST: 550,
    SECOND_BREAKFAST: 330,
    LUNCH: 660,
    SNACK: 220,
    DINNER: 440,
  };
  return DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
    Array.from({ length: 4 }, (_, index) => ({
      id: `${category}-${index}`,
      name: `${category} ${index}`,
      category,
      pricePln: 800,
      calories: calories[category],
      proteinG: (100 * calories[category]) / 2_200,
      carbsG: (250 * calories[category]) / 2_200,
      fatG: (60 * calories[category]) / 2_200,
      allergenCodes: [],
    })),
  );
}

it('fixes the requested MILP assignment without restricting the other day', async () => {
  const fixedAssignments = [{ day: 1, slot: 'BREAKFAST' as const, mealId: 'exact-expensive' }];
  const model = buildMilpModel(compactPool, compactProfile, compactRules, fixedAssignments);
  expect(model.assignments.filter(({ day }) => day === 1).map(({ meal }) => meal.id)).toEqual([
    'exact-expensive',
  ]);
  const result = await new MilpOptimizer().solve(compactProfile, compactPool, {
    rules: compactRules,
    fixedAssignments,
  });
  expect(result.plan?.days.map(({ items }) => items[0].meal.id)).toEqual([
    'exact-expensive',
    'exact-cheap',
  ]);
});

describe('MILP model', () => {
  it('imposes a cutoff on the same objective and distinguishes cutoff infeasibility', async () => {
    const upperBound = 0.02;
    const model = buildMilpModel(compactPool, compactProfile, compactRules, [], upperBound);
    expect(model.problem.subjectTo.at(-1)).toMatchObject({
      name: 'incumbent_objective_upper_bound',
      vars: model.problem.objective.vars,
      bnds: { ub: upperBound },
    });
    const milp = new MilpOptimizer();
    const allowed = await milp.solve(compactProfile, compactPool, {
      rules: compactRules,
      objectiveUpperBound: upperBound,
    });
    const impossible = await milp.solve(compactProfile, compactPool, {
      rules: compactRules,
      objectiveUpperBound: 0,
    });
    expect(allowed.status).toBe('OPTIMAL');
    expect(allowed.evaluation!.objectiveValue).toBeLessThanOrEqual(upperBound);
    expect(impossible.status).toBe('NO_FEASIBLE_PLAN');
  });

  it('retains an independently validated genetic plan when the exact stage times out', async () => {
    const input = { profile: compactProfile, mealPool: compactPool, rules: compactRules };
    const meal = compactPool[0];
    const plan = { days: [1, 2].map((day) => ({ day, items: [{ slot: meal.category, meal }] })) };
    const exact = new MilpOptimizer({
      runWorker: async () => ({ result: null, watchdogTimedOut: true }),
    });
    const { result, cutoff } = await solveHybrid(
      input,
      'seed',
      {
        solve: async () => ({
          algorithm: 'GENETIC',
          status: 'FEASIBLE',
          plan,
          feasible: true,
          solveTimeMs: 0,
          evaluation: null,
        }),
      },
      exact,
    );
    expect(result.plan).toEqual(plan);
    expect(result.status).toBe('FEASIBLE');
    expect(cutoff).toBeGreaterThan(result.evaluation!.objectiveValue);
  });

  it('builds category-only binaries, deviation variables, and all C1-C9 rows', () => {
    const built = buildMilpModel(compactPool, compactProfile, compactRules);
    expect(built.stats).toEqual({
      variables: 22,
      binaryVariables: 6,
      continuousVariables: 16,
      constraints: 26,
    });
    expect(built.assignments.every(({ slot, meal }) => slot === meal.category)).toBe(true);
    expect(built.problem.subjectTo.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'c1_one_1_0',
        'c3_calorie_corridor_1',
        'c4_protein_minimum_1',
        'c5_fat_maximum_1',
        'macro_protein_balance_1',
      ]),
    );
    expect(built.problem.bounds).toHaveLength(16);
  });

  it('removes unavailable, allergenic, diet-incompatible, and disliked meals', () => {
    const meals: CandidateMeal[] = [
      { ...compactPool[0], id: 'safe', dietTags: ['VEGAN'], ingredientCodes: ['rice'] },
      { ...compactPool[0], id: 'allergen', allergenCodes: ['MILK'], dietTags: ['VEGAN'] },
      { ...compactPool[0], id: 'unavailable', isAvailable: false, dietTags: ['VEGAN'] },
      { ...compactPool[0], id: 'wrong-diet', dietTags: ['VEGETARIAN'] },
      {
        ...compactPool[0],
        id: 'disliked',
        dietTags: ['VEGAN'],
        ingredientCodes: ['onion'],
      },
    ];
    expect(
      prepareMilpMealPool(meals, {
        ...compactProfile,
        excludedAllergens: ['MILK'],
        requiredDietTags: ['VEGAN'],
        dislikedIngredientCodes: ['onion'],
      }).map(({ id }) => id),
    ).toEqual(['safe']);
  });

  it('proves the documented S8 budget infeasibility before starting GLPK', () => {
    const proof = proveSimpleInfeasibility(
      scenarioEightPool(),
      {
        targetCalories: 2_200,
        targetProteinG: 100,
        targetCarbsG: 250,
        targetFatG: 60,
        weeklyBudgetPln: 25_000,
        excludedAllergens: [],
      },
      DEFAULT_OPTIMIZER_RULES,
    );
    expect(proof).toMatchObject({ constraints: ['C9'] });
    expect(proof?.message).toContain('28000');
    expect(proof?.message).toContain('25000');
  });
});

describe('MilpOptimizer', () => {
  it('returns the exact known optimum and matches the independent objective', async () => {
    const logs: unknown[] = [];
    const result = await new MilpOptimizer({ log: (entry) => logs.push(entry) }).solve(
      compactProfile,
      compactPool,
      { rules: compactRules, timeLimitMs: 2_000 },
    );
    expect(result).toMatchObject({ algorithm: 'MILP', status: 'OPTIMAL', feasible: true });
    expect(result.plan?.days.map(({ items }) => items[0].meal.id)).toEqual([
      'exact-cheap',
      'exact-cheap',
    ]);
    expect(result.evaluation?.objectiveValue).toBeCloseTo(
      compactRules.weights.cost * (1_400 / 10_000),
      10,
    );
    expect(result.diagnostics?.rawObjective).toBeCloseTo(result.evaluation!.objectiveValue, 10);
    expect(result.diagnostics?.objectiveDifference).toBeLessThan(1e-9);
    expect(logs).toHaveLength(2);
  });

  it('reports S8 as INFEASIBLE with the violated C9 proof', async () => {
    const result = await new MilpOptimizer().solve(
      {
        targetCalories: 2_200,
        targetProteinG: 100,
        targetCarbsG: 250,
        targetFatG: 60,
        weeklyBudgetPln: 25_000,
        excludedAllergens: [],
      },
      scenarioEightPool(),
    );
    expect(result).toMatchObject({ status: 'INFEASIBLE', feasible: false, plan: null });
    expect(result.message).toContain('C9');
  });

  it('accepts a GLP_FEAS incumbent only after independent evaluation', async () => {
    const built = buildMilpModel(compactPool, compactProfile, compactRules);
    const selectedVariables = Object.fromEntries(
      built.assignments.map((assignment) => [
        assignment.variable,
        assignment.meal.id === 'exact-cheap' ? 1 : 0,
      ]),
    );
    const optimizer = new MilpOptimizer({
      runWorker: async () => ({
        watchdogTimedOut: false,
        result: {
          name: 'synthetic_feasible_incumbent',
          time: 1,
          result: { status: 2, z: 0.028, vars: selectedVariables },
        },
      }),
    });
    const result = await optimizer.solve(compactProfile, compactPool, {
      rules: compactRules,
      timeLimitMs: 1_000,
    });
    expect(result).toMatchObject({ status: 'FEASIBLE', feasible: true });
    expect(result.evaluation?.constraintViolations).toEqual([]);
  });

  it('never turns a timed-out worker without an incumbent into a plan', async () => {
    const optimizer = new MilpOptimizer({
      runWorker: async () => ({ result: null, watchdogTimedOut: true }),
    });
    const result = await optimizer.solve(compactProfile, compactPool, {
      rules: compactRules,
      timeLimitMs: 1_000,
      hardTimeoutMs: 10,
    });
    expect(result).toMatchObject({
      status: 'TIMEOUT',
      feasible: false,
      plan: null,
      evaluation: null,
    });
  });

  it('keeps the event loop responsive while GLPK runs in a worker', async () => {
    const built = buildMilpModel(compactPool, compactProfile, compactRules);
    let timerFired = false;
    const solving = solveMilpInWorker(
      built.problem,
      { msglev: 0, presol: true, tmlim: 1 },
      { hardTimeoutMs: 1_000, startupDelayMs: 50 },
    );
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        timerFired = true;
        resolve();
      }, 5);
    });
    expect(timerFired).toBe(true);
    await expect(solving).resolves.toMatchObject({ watchdogTimedOut: false });
  });

  it('terminates the worker at the emergency watchdog deadline', async () => {
    const built = buildMilpModel(compactPool, compactProfile, compactRules);
    await expect(
      solveMilpInWorker(
        built.problem,
        { msglev: 0, presol: true, tmlim: 1 },
        { hardTimeoutMs: 5, startupDelayMs: 100 },
      ),
    ).resolves.toEqual({ result: null, watchdogTimedOut: true });
  });
});
