import seedrandom from 'seedrandom';
import {
  DEFAULT_OPTIMIZER_RULES,
  GeneticOptimizer,
  compareIndividuals,
  convergenceHistoryToCsv,
  createGeneticContext,
  decodeChromosome,
  evaluateChromosome,
  mutateChromosome,
  runGeneticAlgorithm,
  tournamentSelect,
  uniformCrossover,
  type CandidateMeal,
  type GeneticConfig,
  type MealCategory,
  type OptimizationProfile,
} from '../src/index.ts';

const profile: OptimizationProfile = {
  targetCalories: 2_000,
  targetProteinG: 100,
  targetCarbsG: 250,
  targetFatG: 50,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};

const nutrition: Record<
  MealCategory,
  Pick<CandidateMeal, 'calories' | 'proteinG' | 'carbsG' | 'fatG'>
> = {
  BREAKFAST: { calories: 500, proteinG: 25, carbsG: 62.5, fatG: 12.5 },
  SECOND_BREAKFAST: { calories: 300, proteinG: 15, carbsG: 37.5, fatG: 7.5 },
  LUNCH: { calories: 600, proteinG: 30, carbsG: 75, fatG: 15 },
  SNACK: { calories: 200, proteinG: 10, carbsG: 25, fatG: 5 },
  DINNER: { calories: 400, proteinG: 20, carbsG: 50, fatG: 10 },
};

function pool(): CandidateMeal[] {
  return DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
    Array.from({ length: 5 }, (_, index) => ({
      id: `${category}-${index}`,
      name: `${category} ${index}`,
      category,
      pricePln: 800 + index * 50,
      ...nutrition[category],
      allergenCodes: [],
      isAvailable: true,
    })),
  );
}

const testConfig: Partial<GeneticConfig> = {
  populationSize: 24,
  maxGenerations: 12,
  stagnationGenerations: 20,
  eliteCount: 3,
  tournamentSize: 3,
  crossoverRate: 0.85,
  mutationRate: 0.1,
  targetedMutationRate: 0.2,
  seed: 'repeatable-test',
};

function validChromosome(meals: readonly CandidateMeal[]) {
  const byCategory = new Map(
    DEFAULT_OPTIMIZER_RULES.slots.map((slot) => [
      slot,
      meals.flatMap((meal, index) => (meal.category === slot ? [index] : [])),
    ]),
  );
  return Array.from({ length: 35 }, (_, geneIndex) => {
    const day = Math.floor(geneIndex / 5);
    const slot = DEFAULT_OPTIMIZER_RULES.slots[geneIndex % 5];
    return byCategory.get(slot)![Math.floor(day / 2)];
  });
}

it('keeps fixed genes through initialization, crossover and mutation in the genetic worker', async () => {
  const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 1 };
  const result = await new GeneticOptimizer({
    config: { ...testConfig, crossoverRate: 1, mutationRate: 1, targetedMutationRate: 1 },
  }).solve(profile, pool(), {
    rules,
    fixedAssignments: [
      { day: 1, slot: 'BREAKFAST', mealId: 'BREAKFAST-4' },
      { day: 1, slot: 'LUNCH', mealId: 'LUNCH-4' },
    ],
  });
  expect(result.feasible).toBe(true);
  expect(result.plan?.days[0].items.map(({ meal }) => meal.id)).toEqual(
    expect.arrayContaining(['BREAKFAST-4', 'LUNCH-4']),
  );
});

describe('genetic representation and operators', () => {
  it('decodes a 35-gene chromosome into 7 × 5 category-correct slots', () => {
    const meals = pool();
    const context = createGeneticContext(meals, profile, DEFAULT_OPTIMIZER_RULES, testConfig);
    const plan = decodeChromosome(validChromosome(meals), context);
    expect(plan.days).toHaveLength(7);
    expect(plan.days.every(({ items }) => items.length === 5)).toBe(true);
    expect(
      plan.days.every(({ items }) => items.every(({ slot, meal }) => slot === meal.category)),
    ).toBe(true);
  });

  it('keeps every gene in its category across 1000 mutations', () => {
    const meals = pool();
    const context = createGeneticContext(meals, profile, DEFAULT_OPTIMIZER_RULES, {
      ...testConfig,
      mutationRate: 1,
    });
    const random = seedrandom('1000-mutations');
    let chromosome = validChromosome(meals);
    let reference = evaluateChromosome(chromosome, context);
    for (let iteration = 0; iteration < 1_000; iteration += 1) {
      chromosome = mutateChromosome(chromosome, context, random, reference);
      const plan = decodeChromosome(chromosome, context);
      expect(
        plan.days.every(({ items }) => items.every(({ slot, meal }) => slot === meal.category)),
      ).toBe(true);
      reference = evaluateChromosome(chromosome, context);
    }
  });

  it('tests tournament selection and uniform crossover independently', () => {
    const meals = pool();
    const context = createGeneticContext(meals, profile, DEFAULT_OPTIMIZER_RULES, testConfig);
    const feasible = evaluateChromosome(validChromosome(meals), context);
    const repeated = evaluateChromosome(
      Array.from({ length: 35 }, (_, geneIndex) => {
        const slot = DEFAULT_OPTIMIZER_RULES.slots[geneIndex % 5];
        return meals.findIndex((meal) => meal.category === slot);
      }),
      context,
    );
    expect(feasible.evaluation.feasible).toBe(true);
    expect(repeated.evaluation.feasible).toBe(false);
    expect(compareIndividuals(feasible, repeated)).toBeLessThan(0);

    const selected = tournamentSelect([feasible], seedrandom('tournament'), 3);
    expect(selected).toBe(feasible);
    const [first, second] = uniformCrossover(
      feasible.chromosome,
      repeated.chromosome,
      seedrandom('crossover'),
      1,
    );
    expect(first).toHaveLength(35);
    expect(second).toHaveLength(35);
    for (const child of [first, second]) {
      const plan = decodeChromosome(child, context);
      expect(
        plan.days.every(({ items }) => items.every(({ slot, meal }) => slot === meal.category)),
      ).toBe(true);
    }
  });
});

describe('genetic run', () => {
  it('is deterministic for the same seed and generation budget', () => {
    const meals = pool();
    const context = createGeneticContext(meals, profile, DEFAULT_OPTIMIZER_RULES, testConfig);
    const first = runGeneticAlgorithm(context);
    const second = runGeneticAlgorithm(context);
    expect(second.plan).toEqual(first.plan);
    expect(second.evaluation).toEqual(first.evaluation);
    expect(second.history).toEqual(first.history);
    expect(second.stopReason).toBe(first.stopReason);
  });

  it('preserves or improves the best feasible objective through elitism', () => {
    const result = runGeneticAlgorithm(
      createGeneticContext(pool(), profile, DEFAULT_OPTIMIZER_RULES, testConfig),
    );
    const objectives = result.history
      .map(({ bestFeasibleObjective }) => bestFeasibleObjective)
      .filter((value): value is number => value !== null);
    expect(objectives.length).toBeGreaterThan(1);
    for (let index = 1; index < objectives.length; index += 1) {
      expect(objectives[index]).toBeLessThanOrEqual(objectives[index - 1] + 1e-12);
    }
  });

  it('exports convergence history as CSV', () => {
    const result = runGeneticAlgorithm(
      createGeneticContext(pool(), profile, DEFAULT_OPTIMIZER_RULES, {
        ...testConfig,
        maxGenerations: 2,
      }),
    );
    const csv = convergenceHistoryToCsv(result.history);
    expect(csv).toContain('generation,bestObjective');
    expect(csv).toContain('feasibleCount,bestFitness');
    for (const point of result.history) {
      expect(point.bestFitness).toBeGreaterThanOrEqual(point.averageFitness - 1e-12);
      expect(point.bestFitness).toBeLessThanOrEqual(1);
    }
    expect(csv.split('\n')).toHaveLength(result.history.length + 1);
  });

  it('runs through the common Optimizer interface in a worker thread', async () => {
    const result = await new GeneticOptimizer({
      config: { ...testConfig, maxGenerations: 3, populationSize: 12 },
    }).solve(profile, pool(), {
      seed: 'worker-test',
      timeLimitMs: 1_000,
      hardTimeoutMs: 3_000,
    });
    expect(result).toMatchObject({ algorithm: 'GENETIC', status: 'FEASIBLE', feasible: true });
    expect(result.evaluation?.constraintViolations).toEqual([]);
    expect(result.diagnostics?.generations).toBeGreaterThan(0);
  });
});
