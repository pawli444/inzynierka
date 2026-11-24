import {
  DEFAULT_OPTIMIZER_RULES,
  GeneticOptimizer,
  GreedyOptimizer,
  MilpOptimizer,
  createOptimizer,
  optimizeWithCascade,
  parseOptimizerStrategy,
  resolveOptimizerStrategy,
  type CandidateMeal,
  type OptimizationProfile,
  type Optimizer,
  type OptimizerName,
  type OptimizerOptions,
  type OptimizerResult,
  type PoolSelectionResult,
} from '../src/index.ts';

const profile: OptimizationProfile = {
  targetCalories: 400,
  targetProteinG: 20,
  targetCarbsG: 50,
  targetFatG: 10,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};
const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 1, slots: ['BREAKFAST'] as const };

const meal = (id: string): CandidateMeal => ({
  id,
  name: id,
  category: 'BREAKFAST',
  pricePln: 1_000,
  calories: 400,
  proteinG: 20,
  carbsG: 50,
  fatG: 10,
  allergenCodes: [],
});

const selection = (same = false): PoolSelectionResult => ({
  status: 'READY',
  meals: [meal('top')],
  fullPool: same ? [meal('top')] : [meal('top'), meal('full')],
  scores: {},
  minimumPerCategory: 1,
  countsByCategory: {
    BREAKFAST: 1,
    SECOND_BREAKFAST: 1,
    LUNCH: 1,
    SNACK: 1,
    DINNER: 1,
  },
  insufficientCategories: [],
  seed: 'test',
  poolVersion: '1',
  selectionId: 'selection',
});

const result = (
  algorithm: OptimizerName,
  status: OptimizerResult['status'],
  feasible = false,
): OptimizerResult =>
  ({
    algorithm,
    status,
    plan: feasible
      ? { days: [{ day: 1, items: [{ slot: 'BREAKFAST', meal: meal('top') }] }] }
      : null,
    solveTimeMs: 1,
    feasible,
    evaluation: feasible ? { feasible: true } : null,
  }) as OptimizerResult;

class StubOptimizer implements Optimizer {
  constructor(
    readonly name: OptimizerName,
    readonly results: OptimizerResult[],
    readonly calls: Array<{ meals: readonly CandidateMeal[]; options?: OptimizerOptions }>,
  ) {}

  async solve(
    _profile: OptimizationProfile,
    meals: readonly CandidateMeal[],
    options?: OptimizerOptions,
  ) {
    this.calls.push({ meals, options });
    return this.results.shift() ?? result(this.name, 'TIMEOUT');
  }
}

it('reports attempt wall time independently of the optimizer native solveTimeMs', async () => {
  let clock = 0;
  const observed: Array<{ algorithm: string; wallMs: number; nativeMs: number }> = [];
  await optimizeWithCascade(
    profile,
    selection(true),
    { configuredStrategy: 'greedy', rules },
    {
      now: () => clock,
      factory: () => ({
        name: 'GREEDY',
        solve: async () => {
          clock += 123;
          return result('GREEDY', 'FEASIBLE', true);
        },
      }),
      observeAttempt: (attempt, wallMs) =>
        observed.push({ algorithm: attempt.algorithm, wallMs, nativeMs: attempt.solveTimeMs }),
    },
  );
  expect(observed).toEqual([{ algorithm: 'GREEDY', wallMs: 123, nativeMs: 1 }]);
});

describe('optimizer factory and authorization', () => {
  it('creates all configured optimizer implementations', () => {
    expect(createOptimizer('milp')).toBeInstanceOf(MilpOptimizer);
    expect(createOptimizer('genetic')).toBeInstanceOf(GeneticOptimizer);
    expect(createOptimizer('greedy')).toBeInstanceOf(GreedyOptimizer);
    expect(parseOptimizerStrategy(undefined)).toBe('genetic');
    expect(parseOptimizerStrategy('MILP')).toBe('milp');
    expect(parseOptimizerStrategy('GENETIC')).toBe('genetic');
    expect(() => parseOptimizerStrategy('random')).toThrow('must be milp, genetic, or greedy');
  });

  it('allows only ADMIN to override the configured strategy', () => {
    expect(
      resolveOptimizerStrategy({ configured: 'genetic', requested: 'milp', role: 'ADMIN' }),
    ).toBe('milp');
    expect(() =>
      resolveOptimizerStrategy({ configured: 'genetic', requested: 'milp', role: 'CLIENT' }),
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'FORBIDDEN' }));
  });
});

describe('optimization cascade', () => {
  it('shortens only MILP native attempts while retaining the shared hard deadline and validation', async () => {
    const calls: StubOptimizer['calls'] = [];
    const outcome = await optimizeWithCascade(
      profile,
      selection(true),
      { rules, milpAttemptLimitMs: 2000, configuredStrategy: 'milp' },
      {
        now: () => 0,
        factory: () => new StubOptimizer('MILP', [result('MILP', 'FEASIBLE', true)], calls),
      },
    );
    expect(calls[0].options).toMatchObject({ timeLimitMs: 2000, hardTimeoutMs: 8000 });
    expect(outcome.result.evaluation?.feasible).toBe(true);
  });

  it('preserves the genetic attempt budget when HTTP supplies a shorter MILP limit', async () => {
    const calls: StubOptimizer['calls'] = [];
    await optimizeWithCascade(
      profile,
      selection(true),
      { rules, milpAttemptLimitMs: 2000, configuredStrategy: 'genetic' },
      {
        now: () => 0,
        factory: () => new StubOptimizer('GENETIC', [result('GENETIC', 'FEASIBLE', true)], calls),
      },
    );
    expect(calls[0].options).toMatchObject({ timeLimitMs: 4000, hardTimeoutMs: 8000 });
  });

  it.each([0, -1, NaN, Infinity, 4001])('rejects invalid native MILP limits: %s', async (limit) => {
    await expect(
      optimizeWithCascade(profile, selection(true), { milpAttemptLimitMs: limit }),
    ).rejects.toThrow('milpAttemptLimitMs');
  });

  it('rejects a false feasibility claim from a solver', async () => {
    const fake = result('MILP', 'FEASIBLE', true);
    fake.plan = { days: [] };
    await expect(
      optimizeWithCascade(
        profile,
        selection(true),
        { configuredStrategy: 'milp', fallbackEnabled: false, rules },
        { factory: () => new StubOptimizer('MILP', [fake], []) },
      ),
    ).rejects.toMatchObject({ code: 'OPTIMIZER_TIMEOUT' });
  });

  it('stops on proven infeasibility when the initial pool already is full', async () => {
    const calls: StubOptimizer['calls'] = [];
    await expect(
      optimizeWithCascade(
        profile,
        selection(true),
        { configuredStrategy: 'milp', rules },
        { factory: () => new StubOptimizer('MILP', [result('MILP', 'INFEASIBLE')], calls) },
      ),
    ).rejects.toMatchObject({ code: 'OPTIMIZER_INFEASIBLE' });
    expect(calls).toHaveLength(1);
  });

  it('recovers from a thrown solver error and refuses a late result', async () => {
    let clock = 0;
    const faulty: Optimizer = {
      name: 'MILP',
      async solve() {
        throw new Error('worker failed');
      },
    };
    const working: Optimizer = {
      name: 'GENETIC',
      async solve() {
        clock = 8001;
        return result('GENETIC', 'FEASIBLE', true);
      },
    };
    await expect(
      optimizeWithCascade(
        profile,
        selection(true),
        { configuredStrategy: 'milp', rules },
        { now: () => clock, factory: (strategy) => (strategy === 'milp' ? faulty : working) },
      ),
    ).rejects.toMatchObject({ code: 'OPTIMIZER_TIMEOUT' });
  });

  it('returns a feasible primary result without unnecessary fallback', async () => {
    const calls: StubOptimizer['calls'] = [];
    const milp = new StubOptimizer('MILP', [result('MILP', 'FEASIBLE', true)], calls);
    const outcome = await optimizeWithCascade(
      profile,
      selection(),
      { configuredStrategy: 'milp', rules },
      { factory: () => milp },
    );
    expect(outcome).toMatchObject({ fallbackUsed: false, pool: 'TOP_N' });
    expect(outcome.result.algorithm).toBe('MILP');
    expect(calls).toHaveLength(1);
  });

  it('expands to the full pool, then falls back while time remains', async () => {
    const calls: StubOptimizer['calls'] = [];
    const optimizers = {
      milp: new StubOptimizer(
        'MILP',
        [result('MILP', 'TIMEOUT'), result('MILP', 'TIMEOUT')],
        calls,
      ),
      genetic: new StubOptimizer('GENETIC', [result('GENETIC', 'FEASIBLE', true)], calls),
      greedy: new StubOptimizer('GREEDY', [], calls),
    };
    const outcome = await optimizeWithCascade(
      profile,
      selection(),
      { configuredStrategy: 'milp', totalTimeLimitMs: 8_000, rules },
      { factory: (strategy) => optimizers[strategy] },
    );
    expect(outcome).toMatchObject({ fallbackUsed: true, pool: 'FULL' });
    expect(outcome.attempts.map(({ algorithm, pool }) => `${algorithm}:${pool}`)).toEqual([
      'MILP:TOP_N',
      'MILP:FULL',
      'GENETIC:FULL',
    ]);
    expect(calls.every(({ options }) => (options?.timeLimitMs ?? 0) <= 4_000)).toBe(true);
  });

  it('returns 422 after proven infeasibility of the full pool', async () => {
    const calls: StubOptimizer['calls'] = [];
    const milp = new StubOptimizer(
      'MILP',
      [result('MILP', 'INFEASIBLE'), result('MILP', 'INFEASIBLE')],
      calls,
    );
    await expect(
      optimizeWithCascade(
        profile,
        selection(),
        { configuredStrategy: 'milp' },
        { factory: () => milp },
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: 'OPTIMIZER_INFEASIBLE' });
    expect(calls).toHaveLength(2);
  });

  it('disables all retries and fallback for a benchmark run', async () => {
    const calls: StubOptimizer['calls'] = [];
    const milp = new StubOptimizer('MILP', [result('MILP', 'TIMEOUT')], calls);
    await expect(
      optimizeWithCascade(
        profile,
        selection(),
        { configuredStrategy: 'milp', fallbackEnabled: false },
        { factory: () => milp },
      ),
    ).rejects.toMatchObject({ statusCode: 504, code: 'OPTIMIZER_TIMEOUT' });
    expect(calls).toHaveLength(1);
  });
});
