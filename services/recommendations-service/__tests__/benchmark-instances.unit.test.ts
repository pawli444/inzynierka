import {
  benchmarkDataHash,
  benchmarkSolverInput,
  generateBenchmarkInstance,
  generateBenchmarkSuite,
  validateBenchmarkInstance,
  type BenchmarkInstance,
} from '../src/benchmark/instances.ts';
import { BENCHMARK_SCENARIOS, getBenchmarkScenario } from '../src/benchmark/scenarios.ts';
import { MEAL_SLOTS } from '../src/domain/types.ts';
import { evaluatePlan } from '../src/evaluation/evaluate-plan.ts';

describe('benchmark instance generator', () => {
  const tuning = generateBenchmarkSuite({ split: 'tuning' });
  const evaluation = generateBenchmarkSuite({ split: 'evaluation' });

  it('implements the ten planned scenario definitions with prices in grosze', () => {
    expect(
      BENCHMARK_SCENARIOS.map(({ id, calories, menuSize }) => [id, calories, menuSize]),
    ).toEqual([
      ['S1', 1600, 100],
      ['S2', 1600, 300],
      ['S3', 2200, 100],
      ['S4', 2200, 300],
      ['S5', 3200, 300],
      ['S6', 1600, 300],
      ['S7', 3200, 300],
      ['S8', 2200, 50],
      ['S9', 2200, 500],
      ['S10', 3500, 300],
    ]);
    expect(getBenchmarkScenario('S4').budgetGrosze).toBe(35_000);
    expect(getBenchmarkScenario('S8').budgetGrosze).toBe(25_000);
    expect(getBenchmarkScenario('S10').calorieTolerance).toBe(0.03);
  });

  it('creates five balanced, distinct instances per scenario for each split', () => {
    for (const suite of [tuning, evaluation]) {
      expect(suite).toHaveLength(50);
      expect(new Set(suite.map(({ dataHash }) => dataHash)).size).toBe(50);
      for (const scenario of BENCHMARK_SCENARIOS) {
        const instances = suite.filter(({ scenarioId }) => scenarioId === scenario.id);
        expect(instances).toHaveLength(5);
        for (const instance of instances) {
          expect(() => validateBenchmarkInstance(instance)).not.toThrow();
          expect(instance.meals).toHaveLength(scenario.menuSize);
          expect(new Set(instance.meals.map(({ id }) => id)).size).toBe(scenario.menuSize);
          for (const slot of MEAL_SLOTS) {
            expect(instance.meals.filter(({ category }) => category === slot)).toHaveLength(
              scenario.menuSize / 5,
            );
          }
          expect(new Set(instance.meals.map(({ calories }) => calories)).size).toBeGreaterThan(20);
        }
      }
    }
  });

  it('reproduces identical inputs, certificates and hashes for the same seed', () => {
    expect(generateBenchmarkSuite({ split: 'evaluation' })).toEqual(evaluation);
    const options = { scenarioId: 'S2' as const, split: 'tuning' as const, instanceIndex: 0 };
    expect(generateBenchmarkInstance({ ...options, masterSeed: 'another-seed' }).dataHash).not.toBe(
      generateBenchmarkInstance(options).dataHash,
    );
  });

  it('keeps tuning and evaluation seeds, hashes and meal identifiers disjoint', () => {
    const tuningSeeds = new Set(tuning.map(({ seed }) => seed));
    const tuningHashes = new Set(tuning.map(({ dataHash }) => dataHash));
    const tuningMealIds = new Set(tuning.flatMap(({ meals }) => meals.map(({ id }) => id)));
    for (const instance of evaluation) {
      expect(tuningSeeds.has(instance.seed)).toBe(false);
      expect(tuningHashes.has(instance.dataHash)).toBe(false);
      expect(instance.meals.some(({ id }) => tuningMealIds.has(id))).toBe(false);
    }
  });

  it('independently verifies all feasible certificates, including S4 and S10', () => {
    for (const instance of [...tuning, ...evaluation]) {
      if (instance.scenarioId === 'S8') continue;
      expect(instance.feasibility.kind).toBe('WITNESS');
      if (instance.feasibility.kind !== 'WITNESS') throw new Error('Missing witness');
      const result = evaluatePlan(instance.feasibility.plan, instance.profile, instance.rules);
      expect(result.feasible).toBe(true);
      expect(result.constraintViolations).toEqual([]);
      expect(result.totalSlots).toBe(35);
      expect(result.totalCost).toBeLessThanOrEqual(instance.profile.weeklyBudgetPln);
      expect(
        result.dailyTotals.every(
          ({ calories }) =>
            Math.abs(calories / instance.profile.targetCalories - 1) <=
            instance.rules.calorieTolerance,
        ),
      ).toBe(true);
    }
  });

  it('proves S8 infeasible from the entire menu price lower bound', () => {
    for (const instance of [...tuning, ...evaluation].filter(
      ({ scenarioId }) => scenarioId === 'S8',
    )) {
      expect(instance.meals.every(({ pricePln }) => pricePln >= 800)).toBe(true);
      expect(instance.feasibility.kind).toBe('BUDGET_LOWER_BOUND');
      if (instance.feasibility.kind !== 'BUDGET_LOWER_BOUND') throw new Error('Missing proof');
      expect(instance.feasibility.minimumWeeklyCostGrosze).toBeGreaterThanOrEqual(28_000);
      expect(instance.feasibility.minimumWeeklyCostGrosze).toBeGreaterThan(
        instance.profile.weeklyBudgetPln,
      );
    }
  });

  it('provides the full hard-filtered pool without certificates or shared mutable state', () => {
    for (const scenarioId of ['S6', 'S7', 'S9'] as const) {
      const instance = evaluation.find((entry) => entry.scenarioId === scenarioId)!;
      const original = JSON.stringify(instance);
      const input = benchmarkSolverInput(instance);
      expect(Object.keys(input).sort()).toEqual(['mealPool', 'profile', 'rules']);
      expect(
        input.mealPool.every(
          (meal) =>
            !meal.allergenCodes.some((code) => input.profile.excludedAllergens.includes(code)),
        ),
      ).toBe(true);
      expect(
        input.mealPool.every((meal) =>
          input.profile.requiredDietTags!.every((tag) => meal.dietTags?.includes(tag)),
        ),
      ).toBe(true);
      if (scenarioId === 'S9') expect(input.mealPool).toHaveLength(500);
      if (scenarioId === 'S6' || scenarioId === 'S7')
        expect(input.mealPool.length).toBeLessThan(instance.meals.length);
      input.mealPool[0].calories = 1;
      input.profile.targetCalories = 1;
      input.rules.weights.cost = 1;
      expect(JSON.stringify(instance)).toBe(original);
      expect(benchmarkSolverInput(instance)).not.toEqual(input);
    }
  });

  it('rejects modified measured inputs and invalid certificates', () => {
    const modified = generateBenchmarkInstance({
      scenarioId: 'S4',
      split: 'tuning',
      instanceIndex: 0,
    });
    modified.meals[0].pricePln += 1;
    expect(() => validateBenchmarkInstance(modified)).toThrow('hash mismatch');

    const missingMeal = JSON.parse(JSON.stringify(evaluation[0])) as BenchmarkInstance;
    if (missingMeal.feasibility.kind !== 'WITNESS') throw new Error('Missing witness');
    missingMeal.feasibility.plan.days[0].items[0].meal.id = 'not-in-the-menu';
    expect(() => validateBenchmarkInstance(missingMeal)).toThrow('Witness meal');

    const forbidden = JSON.parse(
      JSON.stringify(evaluation.find(({ scenarioId }) => scenarioId === 'S7')!),
    ) as BenchmarkInstance;
    if (forbidden.feasibility.kind !== 'WITNESS') throw new Error('Missing witness');
    const mealId = forbidden.feasibility.plan.days[0].items[0].meal.id;
    forbidden.meals.find(({ id }) => id === mealId)!.dietTags = [];
    forbidden.dataHash = benchmarkDataHash(forbidden);
    expect(() => validateBenchmarkInstance(forbidden)).toThrow('Witness meal');

    const overBudget = JSON.parse(
      JSON.stringify(evaluation.find(({ scenarioId }) => scenarioId === 'S4')!),
    ) as BenchmarkInstance;
    overBudget.profile.weeklyBudgetPln = 1;
    overBudget.dataHash = benchmarkDataHash(overBudget);
    expect(() => validateBenchmarkInstance(overBudget)).toThrow('witness violates');

    const falseProof = JSON.parse(
      JSON.stringify(evaluation.find(({ scenarioId }) => scenarioId === 'S8')!),
    ) as BenchmarkInstance;
    falseProof.profile.weeklyBudgetPln = 100_000;
    falseProof.dataHash = benchmarkDataHash(falseProof);
    expect(() => validateBenchmarkInstance(falseProof)).toThrow('proof is invalid');
  });

  it('rejects invalid split, empty seed, noninteger indices and undersized suites', () => {
    const options = { scenarioId: 'S1' as const, split: 'tuning' as const, instanceIndex: 0 };
    for (const instanceIndex of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => generateBenchmarkInstance({ ...options, instanceIndex })).toThrow();
    }
    expect(() => generateBenchmarkInstance({ ...options, masterSeed: ' ' })).toThrow();
    expect(() => generateBenchmarkInstance({ ...options, split: 'wrong' as 'tuning' })).toThrow();
    expect(() => generateBenchmarkInstance({ ...options, scenarioId: 'S11' as 'S1' })).toThrow();
    for (const instancesPerScenario of [0, 4, 5.5, Number.NaN]) {
      expect(() => generateBenchmarkSuite({ split: 'evaluation', instancesPerScenario })).toThrow();
    }
  });

  it('rejects nonfinite proof budgets and certificate kinds inconsistent with the scenario', () => {
    const instance = generateBenchmarkInstance({
      scenarioId: 'S8',
      split: 'tuning',
      instanceIndex: 0,
    });
    instance.profile.weeklyBudgetPln = Number.NaN;
    instance.dataHash = benchmarkDataHash(instance);
    expect(() => validateBenchmarkInstance(instance)).toThrow('budget must be positive and finite');

    const wrongCertificate = generateBenchmarkInstance({
      scenarioId: 'S1',
      split: 'tuning',
      instanceIndex: 0,
    });
    wrongCertificate.feasibility = { kind: 'BUDGET_LOWER_BOUND', minimumWeeklyCostGrosze: 999_999 };
    expect(() => validateBenchmarkInstance(wrongCertificate)).toThrow(
      'Unexpected benchmark feasibility',
    );
  });
});
