import {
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
  targetCalories: 2_000,
  targetProteinG: 100,
  targetCarbsG: 250,
  targetFatG: 60,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};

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
    plan: feasible ? { days: [] } : null,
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

describe('optimizer factory and authorization', () => {
  it('creates all configured optimizer implementations', () => {
    expect(createOptimizer('milp')).toBeInstanceOf(MilpOptimizer);
    expect(createOptimizer('genetic')).toBeInstanceOf(GeneticOptimizer);
    expect(createOptimizer('greedy')).toBeInstanceOf(GreedyOptimizer);
    expect(parseOptimizerStrategy(undefined)).toBe('milp');
    expect(parseOptimizerStrategy('GENETIC')).toBe('genetic');
    expect(() => parseOptimizerStrategy('random')).toThrow('must be milp, genetic, or greedy');
  });

  it('allows only ADMIN to override the configured strategy', () => {
    expect(
      resolveOptimizerStrategy({ configured: 'milp', requested: 'genetic', role: 'ADMIN' }),
    ).toBe('genetic');
    expect(() =>
      resolveOptimizerStrategy({ configured: 'milp', requested: 'genetic', role: 'CLIENT' }),
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'FORBIDDEN' }));
  });
});

describe('optimization cascade', () => {
  it('returns a feasible primary result without unnecessary fallback', async () => {
    const calls: StubOptimizer['calls'] = [];
    const milp = new StubOptimizer('MILP', [result('MILP', 'FEASIBLE', true)], calls);
    const outcome = await optimizeWithCascade(
      profile,
      selection(),
      { configuredStrategy: 'milp' },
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
      { configuredStrategy: 'milp', totalTimeLimitMs: 8_000 },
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
