import {
  defaultBenchmarkConfig,
  runBenchmark,
  validateBenchmarkConfig,
} from '../src/benchmark/runner.ts';
import type {
  BenchmarkEnvironment,
  BenchmarkRecord,
  BenchmarkConfig,
} from '../src/benchmark/types.ts';
import type { BenchmarkWorker } from '../src/benchmark/worker-client.ts';
import type { OptimizerName } from '../src/optimizers/types.ts';
import { GreedyOptimizer } from '../src/optimizers/greedy.ts';

export const testEnvironment: BenchmarkEnvironment = {
  codeCommit: 'test-commit',
  codeDirty: true,
  sourceHash: 'source-hash',
  nodeVersion: 'v24',
  platform: 'test',
  architecture: 'x64',
  osRelease: 'test',
  cpuModel: 'test',
  logicalCpus: 1,
  totalMemoryBytes: 1024,
};

function config(overrides: Partial<BenchmarkConfig> = {}): BenchmarkConfig {
  return {
    ...defaultBenchmarkConfig(),
    scenarios: ['S2'],
    instancesPerScenario: 1,
    runs: 2,
    timeLimitMs: 1000,
    hardTimeoutMs: 2000,
    ...overrides,
  };
}

function fakeFactory(
  transform?: (
    algorithm: OptimizerName,
    call: number,
    result: Awaited<ReturnType<GreedyOptimizer['solve']>>,
  ) => void,
) {
  const calls: Array<{ algorithm: OptimizerName; seed: string | undefined; ids: string[] }> = [];
  const closed: OptimizerName[] = [];
  const workerFactory = async (algorithm: OptimizerName): Promise<BenchmarkWorker> => {
    let call = 0;
    return {
      async solve(profile, meals, options) {
        calls.push({ algorithm, seed: options.seed, ids: meals.map(({ id }) => id) });
        const result = await new GreedyOptimizer().solve(
          structuredClone(profile),
          structuredClone(meals),
          structuredClone(options),
        );
        result.algorithm = algorithm;
        transform?.(algorithm, call++, result);
        return { result, solveTimeMs: 12, transportTimeMs: 15, workerLost: false };
      },
      async close() {
        closed.push(algorithm);
      },
    };
  };
  return { workerFactory, calls, closed };
}

describe('benchmark runner', () => {
  it('discards three warmups per worker, compares identical pools and evaluates each measured result independently', async () => {
    const factory = fakeFactory((_algorithm, _call, result) => {
      if (result.evaluation) result.evaluation.objectiveValue = -999;
    });
    const records: BenchmarkRecord[] = [];
    const progress: number[] = [];
    const summary = await runBenchmark(config(), {
      ...factory,
      environment: testEnvironment,
      sink: {
        async write(record) {
          records.push(record);
        },
      },
      onProgress(update) {
        progress.push(update.completed);
      },
    });
    expect(summary.measured).toBe(6);
    expect(summary.errors).toBe(0);
    expect(factory.calls).toHaveLength(15);
    expect(factory.closed).toEqual(['MILP', 'GENETIC', 'GREEDY']);
    expect(progress).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(new Set(factory.calls.map(({ ids }) => JSON.stringify(ids))).size).toBe(1);
    expect(new Set(records.map(({ inputHash }) => inputHash)).size).toBe(1);
    for (const record of records) {
      expect(record.feasible).toBe(true);
      expect(record.objectiveValue).toBeGreaterThanOrEqual(0);
      expect(record.warmupCompleted).toBe(3);
      expect(record.solveTimeMs).toBe(12);
      expect(record.transportTimeMs).toBe(15);
      expect(record.environment).toEqual(testEnvironment);
      const calls = factory.calls.filter(({ algorithm }) => algorithm === record.algorithm);
      expect(calls.slice(0, 3).map(({ seed }) => seed)).not.toContain(record.solverSeed);
    }
    // Same seeds across algorithms for paired runs, distinct between repetitions.
    expect(
      new Set(records.filter(({ runIndex }) => runIndex === 0).map(({ solverSeed }) => solverSeed))
        .size,
    ).toBe(1);
    expect(new Set(records.map(({ solverSeed }) => solverSeed)).size).toBe(2);
  });

  it('preserves failures with null quality metrics instead of stale optimizer evaluations', async () => {
    const factory = fakeFactory((algorithm, call, result) => {
      if (algorithm === 'GENETIC' && call >= 3)
        Object.assign(result, { status: 'TIMEOUT', plan: null, feasible: false });
      if (algorithm === 'MILP' && call >= 3)
        Object.assign(result, { status: 'NO_FEASIBLE_PLAN', plan: null, feasible: false });
    });
    const records: BenchmarkRecord[] = [];
    await runBenchmark(config(), {
      ...factory,
      environment: testEnvironment,
      sink: {
        async write(record) {
          records.push(record);
        },
      },
    });
    for (const record of records.filter(({ algorithm }) => algorithm !== 'GREEDY')) {
      expect(record.feasible).toBe(false);
      for (const field of [
        'objectiveValue',
        'calorieMape',
        'macroMape',
        'totalCost',
        'diversityScore',
        'diversityEntropy',
        'constraintViolations',
      ] as const)
        expect(record[field]).toBeNull();
    }
  });

  it('records invalid candidates and algorithm mislabelling as errors without accepting their metrics', async () => {
    const factory = fakeFactory((algorithm, call, result) => {
      if (call < 3) return;
      if (algorithm === 'MILP') result.algorithm = 'GENETIC';
      if (algorithm === 'GENETIC' && result.plan) result.plan.days[0].items[0].meal.calories = 1;
      if (algorithm === 'GREEDY')
        Object.assign(result, { status: 'INFEASIBLE', plan: null, feasible: false });
    });
    const records: BenchmarkRecord[] = [];
    const summary = await runBenchmark(config(), {
      ...factory,
      environment: testEnvironment,
      sink: {
        async write(record) {
          records.push(record);
        },
      },
    });
    expect(summary.errors).toBe(6);
    expect(
      records.every(
        ({ status, feasible, objectiveValue }) =>
          status === 'ERROR' && !feasible && objectiveValue === null,
      ),
    ).toBe(true);
  });

  it('stops and closes the active worker when persistence fails', async () => {
    const factory = fakeFactory();
    await expect(
      runBenchmark(config(), {
        ...factory,
        environment: testEnvironment,
        sink: {
          async write() {
            throw new Error('disk full');
          },
        },
      }),
    ).rejects.toThrow('disk full');
    expect(factory.calls).toHaveLength(4);
    expect(factory.closed).toEqual(['MILP']);
  });

  it('rejects invalid limits and final runs that do not follow the evaluation protocol', () => {
    for (const override of [
      { warmups: 2 },
      { runs: 0 },
      { instancesPerScenario: 0 },
      { timeLimitMs: 1500 },
      { hardTimeoutMs: 1000 },
      { scenarios: ['S2', 'S2'] },
      { masterSeed: '' },
      { purpose: 'final' },
      { purpose: 'final', split: 'evaluation', runs: 2 },
    ] as Partial<BenchmarkConfig>[])
      expect(() => validateBenchmarkConfig(config(override))).toThrow();
    expect(() =>
      validateBenchmarkConfig({
        ...defaultBenchmarkConfig(),
        purpose: 'final',
        split: 'evaluation',
      }),
    ).not.toThrow();
    const finalConfig: BenchmarkConfig = {
      ...defaultBenchmarkConfig(),
      purpose: 'final',
      split: 'evaluation',
    };
    for (const override of [
      { poolMode: 'top-n' },
      { timeLimitMs: 1000 },
      { scenarios: ['S2'] },
      { configurationId: 'other' },
      { genetic: { ...finalConfig.genetic, populationSize: 50 } },
      { rules: { ...finalConfig.rules!, weights: { calories: 0.5, cost: 0.2, macros: 0.3 } } },
    ] as Partial<BenchmarkConfig>[]) {
      expect(() => validateBenchmarkConfig({ ...finalConfig, ...override })).toThrow(
        'Final evaluation requires',
      );
    }
    expect(() =>
      validateBenchmarkConfig(config({ purpose: 'watchdog-check', hardTimeoutMs: 1 })),
    ).not.toThrow();
  });

  it('honors interruption between runs and keeps workers closed', async () => {
    const factory = fakeFactory();
    const controller = new AbortController();
    let rows = 0;
    await expect(
      runBenchmark(config(), {
        ...factory,
        environment: testEnvironment,
        signal: controller.signal,
        sink: {
          async write() {
            rows += 1;
            controller.abort();
          },
        },
      }),
    ).rejects.toThrow('interrupted');
    expect(rows).toBe(1);
    expect(factory.closed).toEqual(['MILP']);
  });

  it('warms replacement workers again after a watchdog timeout', async () => {
    const records: BenchmarkRecord[] = [];
    const factory = fakeFactory();
    let timedOut = false;
    let creates = 0;
    const workerFactory = async (algorithm: OptimizerName) => {
      creates += 1;
      const worker = await factory.workerFactory(algorithm);
      let calls = 0;
      return {
        ...worker,
        async solve(...args: Parameters<BenchmarkWorker['solve']>) {
          const outcome = await worker.solve(...args);
          if (!timedOut && calls++ === 3) {
            timedOut = true;
            return {
              ...outcome,
              workerLost: true,
              result: {
                ...outcome.result,
                status: 'TIMEOUT' as const,
                plan: null,
                feasible: false,
              },
            };
          }
          return outcome;
        },
      };
    };
    await runBenchmark(config(), {
      workerFactory,
      environment: testEnvironment,
      sink: {
        async write(record) {
          records.push(record);
        },
      },
    });
    expect(creates).toBe(4);
    expect(records[0].status).toBe('TIMEOUT');
    expect(records[0].timingKind).toBe('watchdog-elapsed');
    expect(records[0].nativeSolveTimeMs).toBeNull();
    expect(records[1].feasible).toBe(true);
    expect(records[1].warmupCompleted).toBe(3);
    expect(factory.calls).toHaveLength(18);
  });
});
