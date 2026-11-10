import { createBenchmarkWorker } from '../src/benchmark/worker-client.ts';
import { generateBenchmarkInstance, benchmarkSolverInput } from '../src/benchmark/instances.ts';
import { DEFAULT_GENETIC_CONFIG } from '../src/optimizers/genetic-core.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import type { CandidateMeal } from '../src/domain/types.ts';

const profile = {
  targetCalories: 600,
  targetProteinG: 30,
  targetCarbsG: 75,
  targetFatG: 20,
  weeklyBudgetPln: 10_000,
  excludedAllergens: [],
};
const meal: CandidateMeal = {
  id: 'exact',
  name: 'Exact',
  category: 'BREAKFAST',
  pricePln: 700,
  calories: 600,
  proteinG: 30,
  carbsG: 75,
  fatG: 20,
  allergenCodes: [],
};
const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 2, slots: ['BREAKFAST'] as const };

describe('persistent benchmark workers', () => {
  it('reuses the same MILP runtime and repeats the objective without a clock cutoff', async () => {
    const worker = await createBenchmarkWorker('MILP', { ...DEFAULT_GENETIC_CONFIG });
    try {
      const first = await worker.solve(profile, [meal], {
        rules,
        timeLimitMs: 1000,
        hardTimeoutMs: 2000,
      });
      const second = await worker.solve(profile, [meal], {
        rules,
        timeLimitMs: 1000,
        hardTimeoutMs: 2000,
      });
      expect(first.result.status).toBe('OPTIMAL');
      expect(second.result.status).toBe('OPTIMAL');
      expect(first.result.evaluation?.objectiveValue).toBe(
        second.result.evaluation?.objectiveValue,
      );
      expect(first.workerLost).toBe(false);
      expect(first.solveTimeMs).toBeGreaterThan(0);
    } finally {
      await worker.close();
    }
  });

  it('runs the same GA core and greedy baseline on a known feasible instance', async () => {
    for (const algorithm of ['GENETIC', 'GREEDY'] as const) {
      const worker = await createBenchmarkWorker(algorithm, {
        ...DEFAULT_GENETIC_CONFIG,
        populationSize: 10,
        maxGenerations: 5,
      });
      try {
        const result = await worker.solve(profile, [meal], {
          rules,
          seed: 'test',
          timeLimitMs: 1000,
          hardTimeoutMs: 2000,
        });
        expect(result.result.algorithm).toBe(algorithm);
        expect(result.result.feasible).toBe(true);
      } finally {
        await worker.close();
      }
    }
  });

  it('kills a timed out worker without blocking the caller and does not fabricate a candidate', async () => {
    const instance = generateBenchmarkInstance({
      scenarioId: 'S9',
      split: 'tuning',
      instanceIndex: 0,
    });
    const input = benchmarkSolverInput(instance);
    const worker = await createBenchmarkWorker('MILP', { ...DEFAULT_GENETIC_CONFIG });
    try {
      const result = await worker.solve(input.profile, input.mealPool, {
        rules: input.rules,
        timeLimitMs: 1000,
        hardTimeoutMs: 1,
      });
      expect(result.result.status).toBe('TIMEOUT');
      expect(result.result.plan).toBeNull();
      expect(result.workerLost).toBe(true);
    } finally {
      await worker.close();
    }
  });
});
