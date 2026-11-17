import { mealFactory, profileFactory } from '@nutriplan/testing';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import {
  createGeneticContext,
  decodeChromosome,
  uniformCrossover,
  runGeneticAlgorithm,
} from '../src/optimizers/genetic-core.ts';
import {
  buildMilpModel,
  proveSimpleInfeasibility,
  mapMilpSolution,
} from '../src/optimizers/milp-model.ts';
import { MilpOptimizer } from '../src/optimizers/milp.ts';
import seedrandom from 'seedrandom';

const profile = {
  ...profileFactory(),
  targetCalories: 400,
  targetProteinG: 20,
  targetCarbsG: 50,
  targetFatG: 10,
  weeklyBudgetPln: 100000,
};
const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 1, slots: ['BREAKFAST'] as const };
const meals = [mealFactory({ id: 'safe', category: 'BREAKFAST', pricePln: 3000 })];

it.each([
  { populationSize: 1 },
  { populationSize: 2.5 },
  { maxGenerations: 0 },
  { eliteCount: -1 },
  { populationSize: 2, eliteCount: 2 },
  { tournamentSize: 0 },
  { stagnationGenerations: 0 },
  { crossoverRate: -0.1 },
  { mutationRate: 1.1 },
  { targetedMutationRate: NaN },
  { penaltyWeight: 0 },
  { penaltyWeight: Infinity },
])('rejects an invalid GA configuration %j', (config) => {
  expect(() => createGeneticContext(meals, profile, rules, config)).toThrow(RangeError);
});
it('rejects missing categories, malformed genes and incompatible parent lengths', () => {
  expect(() => createGeneticContext([], profile, rules)).toThrow('No meal');
  const context = createGeneticContext(meals, profile, rules);
  expect(() => decodeChromosome([], context)).toThrow('Expected 1');
  expect(() => decodeChromosome([100], context)).toThrow('outside the meal pool');
  expect(() => uniformCrossover([0], [0, 1], seedrandom('parent'), 1)).toThrow('equal length');
});
it('keeps the initial incumbent at a soft deadline and stops a stagnant population', () => {
  const deadline = runGeneticAlgorithm(
    createGeneticContext(meals, profile, rules, { timeLimitMs: Number.MIN_VALUE }),
  );
  expect(deadline).toMatchObject({
    stopReason: 'DEADLINE',
    generations: 0,
    evaluation: { feasible: true },
  });
  const stagnant = runGeneticAlgorithm(
    createGeneticContext(meals, profile, rules, {
      populationSize: 2,
      eliteCount: 1,
      maxGenerations: 10,
      stagnationGenerations: 1,
      mutationRate: 0,
      crossoverRate: 0,
    }),
  );
  expect(stagnant).toMatchObject({
    stopReason: 'STAGNATION',
    generations: 1,
    evaluation: { feasible: true },
  });
});
it('repairs an initially infeasible population and never discards its best feasible elite', () => {
  const low = mealFactory({
    id: 'low',
    category: 'BREAKFAST',
    calories: 300,
    proteinG: 15,
    carbsG: 37.5,
    fatG: 7.5,
    pricePln: 1,
  });
  const result = runGeneticAlgorithm(
    createGeneticContext([low, ...meals], profile, rules, {
      populationSize: 2,
      eliteCount: 1,
      tournamentSize: 2,
      maxGenerations: 10,
      stagnationGenerations: 20,
      mutationRate: 1,
      targetedMutationRate: 0,
      seed: 'repair-0',
    }),
  );
  expect(result.history[0].feasibleCount).toBe(0);
  expect(result.evaluation?.feasible).toBe(true);
  const feasible = result.history.filter((point) => point.bestFeasibleObjective !== null);
  expect(feasible.length).toBeGreaterThan(1);
  expect(feasible[0].bestFeasibleObjective).toBeCloseTo(0.003, 12);
  for (let i = 1; i < feasible.length; i++)
    expect(feasible[i].bestFeasibleObjective!).toBeLessThanOrEqual(
      feasible[i - 1].bestFeasibleObjective!,
    );
});

it.each([0, -1, NaN, Infinity])('rejects an invalid MILP time limit %s', async (timeLimitMs) => {
  await expect(new MilpOptimizer().solve(profile, meals, { rules, timeLimitMs })).rejects.toThrow(
    RangeError,
  );
});
it.each([
  [1, 'TIMEOUT'],
  [3, 'NO_FEASIBLE_PLAN'],
  [4, 'INFEASIBLE'],
  [6, 'ERROR'],
  [99, 'ERROR'],
] as const)(
  'classifies GLPK status %i as %s without inventing a plan',
  async (status, expected) => {
    const optimizer = new MilpOptimizer({
      runWorker: async () => ({
        watchdogTimedOut: false,
        result: { name: 'fixture', time: 0.001, result: { status, z: NaN, vars: {} } },
      }),
    });
    expect(await optimizer.solve(profile, meals, { rules })).toMatchObject({
      status: expected,
      feasible: false,
      plan: null,
    });
  },
);
it('rejects an allegedly optimal worker response that contains no selected assignments', async () => {
  const optimizer = new MilpOptimizer({
    runWorker: async () => ({
      watchdogTimedOut: false,
      result: { name: 'fixture', time: 0, result: { status: 5, z: 0, vars: {} } },
    }),
  });
  const result = await optimizer.solve(profile, meals, { rules });
  expect(result).toMatchObject({ status: 'NO_FEASIBLE_PLAN', feasible: false, plan: null });
  expect(result.evaluation?.constraintViolations.length).toBeGreaterThan(0);
});
it.each([new Error('Native solver failure'), 'Unstructured native failure'])(
  'reports solver exceptions without marking an instance infeasible',
  async (error) => {
    const optimizer = new MilpOptimizer({
      runWorker: async () => {
        throw error;
      },
    });
    expect(await optimizer.solve(profile, meals, { rules })).toMatchObject({
      status: 'ERROR',
      plan: null,
      message: error instanceof Error ? error.message : error,
    });
  },
);
it('validates model dimensions, identity and finite nonnegative nutrition', () => {
  for (const targetCalories of [0, NaN])
    expect(() => buildMilpModel(meals, { ...profile, targetCalories }, rules)).toThrow('positive');
  expect(() => buildMilpModel(meals, profile, { ...rules, days: 0 })).toThrow('days');
  expect(() => buildMilpModel(meals, profile, { ...rules, slots: [] })).toThrow('empty');
  expect(() =>
    buildMilpModel(meals, profile, { ...rules, slots: ['BREAKFAST', 'BREAKFAST'] }),
  ).toThrow('unique');
  expect(() => buildMilpModel([...meals, ...meals], profile, rules)).toThrow('Duplicate');
  for (const change of [{ calories: NaN }, { pricePln: -1 }])
    expect(() => buildMilpModel([{ ...meals[0], ...change }], profile, rules)).toThrow('invalid');
});
it.each([
  [{ days: 3, maximumMealRepeats: 1 }, {}, 'C7'],
  [{}, { targetCalories: 1000 }, 'C3'],
  [{}, { targetCalories: 100 }, 'C3'],
  [{}, { targetProteinG: 100 }, 'C4'],
  [{}, { targetFatG: 1 }, 'C5'],
] as const)(
  'proves a hard-bound contradiction before search: %j %j',
  (ruleChange, profileChange, constraint) => {
    expect(
      proveSimpleInfeasibility(meals, { ...profile, ...profileChange }, { ...rules, ...ruleChange })
        ?.constraints,
    ).toContain(constraint);
  },
);
it('maps only in-category binary selections above the integer threshold', () => {
  const model = buildMilpModel(
    [...meals, mealFactory({ id: 'out-of-scope', category: 'DINNER' })],
    profile,
    rules,
  );
  expect(model.assignments).toHaveLength(1);
  const variable = model.assignments[0].variable;
  expect(mapMilpSolution(model.assignments, { [variable]: 0.5 }, rules).days[0].items).toEqual([]);
  expect(
    mapMilpSolution(model.assignments, { [variable]: 0.5001 }, rules).days[0].items[0].meal.id,
  ).toBe('safe');
});
