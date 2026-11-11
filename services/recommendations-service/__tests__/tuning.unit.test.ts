import { jest } from '@jest/globals';
import {
  calibrationVariants,
  geneticGrid,
  runTuningVariant,
  selectCalibration,
  selectGrid,
  summarizeVariant,
  tuningCases,
  tuningProtocol,
  validateTuningRecords,
  type TuningProtocol,
  type TuningRecord,
  type TuningSummary,
} from '../src/benchmark/tuning.ts';
import { generateBenchmarkInstance } from '../src/benchmark/instances.ts';
import { evaluatePlan } from '../src/evaluation/evaluate-plan.ts';
import type { BenchmarkWorker } from '../src/benchmark/worker-client.ts';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { DEFAULT_OPTIMIZER_RULES, loadOptimizerRules } from '../src/evaluation/config.ts';
import { DEFAULT_GENETIC_CONFIG } from '../src/optimizers/genetic-core.ts';
import { defaultBenchmarkConfig } from '../src/benchmark/runner.ts';
import { OPTIMIZER_DEFAULTS } from '../src/config/optimizer-defaults.ts';

function smallProtocol(): TuningProtocol {
  const protocol = tuningProtocol(true);
  return {
    ...protocol,
    calibrationGenetic: { ...protocol.calibrationGenetic, maxGenerations: 100 },
    calibrationScenarios: ['S2'],
    gridScenarios: ['S2'],
    repeats: 2,
  };
}
async function measuredPrefix() {
  const protocol = smallProtocol();
  const variant = calibrationVariants()[0];
  const instance = generateBenchmarkInstance({
    scenarioId: 'S2',
    split: 'tuning',
    instanceIndex: 0,
    masterSeed: protocol.masterSeed,
  });
  if (instance.feasibility.kind !== 'WITNESS') throw new Error('Missing fixture');
  const plan = instance.feasibility.plan;
  const calls: { algorithm: string; seed?: string }[] = [];
  const close = jest.fn(async () => {});
  const workerFactory = jest.fn(
    async (algorithm) =>
      ({
        async solve(profile, _meals, options) {
          calls.push({ algorithm, seed: options.seed });
          const evaluation = evaluatePlan(plan, profile, options.rules);
          return {
            result: {
              algorithm,
              plan: structuredClone(plan),
              feasible: true,
              evaluation,
              status: 'FEASIBLE',
              solveTimeMs: 1,
              diagnostics:
                algorithm === 'GENETIC' ? { generations: 80, stopReason: 'STAGNATION' } : undefined,
            },
            workerLost: false,
            solveTimeMs: 2,
            transportTimeMs: 3,
          };
        },
        close,
      }) as BenchmarkWorker,
  );
  const rows: TuningRecord[] = [];
  await runTuningVariant(
    protocol,
    'calibration',
    { id: variant.id, genetic: protocol.calibrationGenetic },
    variant.rules,
    {
      workerFactory,
      write: async (row) => {
        rows.push(row);
      },
    },
  );
  return { protocol, variant, rows, workerFactory, calls, close };
}

describe('I-038 tuning protocol', () => {
  it('defines the planned Cartesian grid and 10 attempts on each of three independent tuning scenarios', () => {
    const protocol = tuningProtocol();
    expect(geneticGrid()).toHaveLength(48);
    expect(new Set(geneticGrid().map((entry) => entry.id)).size).toBe(48);
    expect(new Set(geneticGrid().map((entry) => entry.genetic.populationSize))).toEqual(
      new Set([50, 100, 150, 300]),
    );
    expect(new Set(geneticGrid().map((entry) => entry.genetic.crossoverRate))).toEqual(
      new Set([0.7, 0.85, 0.95]),
    );
    expect(new Set(geneticGrid().map((entry) => entry.genetic.mutationRate))).toEqual(
      new Set([0.01, 0.03, 0.05, 0.1]),
    );
    const cases = protocol.grid.flatMap((entry) => tuningCases(protocol, 'grid', entry.id));
    expect(cases).toHaveLength(1440);
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(1440);
    for (const scenario of protocol.gridScenarios) {
      const selected = cases.filter(
        (entry) => entry.variant === protocol.grid[0].id && entry.scenario === scenario,
      );
      expect(selected).toHaveLength(10);
      expect(new Set(selected.map((entry) => entry.instanceIndex)).size).toBe(5);
    }
    expect(protocol.split).toBe('tuning');
  });

  it('pairs measured seeds across configurations and separates data from evaluation', () => {
    const protocol = tuningProtocol();
    const first = tuningCases(protocol, 'grid', protocol.grid[0].id);
    const other = tuningCases(protocol, 'grid', protocol.grid[1].id);
    expect(first.map((entry) => entry.seed)).toEqual(other.map((entry) => entry.seed));
    expect(first.map((entry) => entry.id)).not.toEqual(other.map((entry) => entry.id));
    const options = {
      scenarioId: 'S2' as const,
      instanceIndex: 0,
      masterSeed: protocol.masterSeed,
    };
    expect(generateBenchmarkInstance({ ...options, split: 'tuning' }).seed).not.toBe(
      generateBenchmarkInstance({ ...options, split: 'evaluation' }).seed,
    );
  });

  it('warms each persistent method once, evaluates canonical plans and stores replayable picks', async () => {
    const { protocol, rows, workerFactory, calls, close } = await measuredPrefix();
    expect(rows).toHaveLength(6);
    expect(workerFactory).toHaveBeenCalledTimes(3);
    expect(calls).toHaveLength(15); // three warmups + two measurements for each method
    expect(close).toHaveBeenCalledTimes(3);
    expect(rows.every((row) => row.warmups === 3 && row.feasible && row.picks?.length === 7)).toBe(
      true,
    );
    expect(
      rows
        .filter((row) => row.algorithm === 'GENETIC')
        .every((row) => row.convergenceGeneration === 20),
    ).toBe(true);
    expect(() => validateTuningRecords(protocol, rows)).not.toThrow();
  });

  it('resumes by case IDs without repeating durable measurements', async () => {
    const { protocol, variant, rows, workerFactory } = await measuredPrefix();
    workerFactory.mockClear();
    const write = jest.fn(async () => {});
    await runTuningVariant(
      protocol,
      'calibration',
      { id: variant.id, genetic: protocol.calibrationGenetic },
      variant.rules,
      { previous: rows, workerFactory, write },
    );
    expect(write).not.toHaveBeenCalled();
    expect(workerFactory).not.toHaveBeenCalled();
  });

  it('rejects duplicate/incomplete/tampered evidence including recomputation of saved metrics', async () => {
    const { protocol, rows } = await measuredPrefix();
    expect(() => validateTuningRecords(protocol, [...rows, rows[0]])).toThrow('duplicate');
    expect(() => validateTuningRecords(protocol, rows, undefined, true)).toThrow('Incomplete');
    const modified = structuredClone(rows);
    modified[0].evaluation!.totalCost++;
    expect(() => validateTuningRecords(protocol, modified)).toThrow('Invalid tuning');
    modified[0] = { ...rows[0], inputHash: 'wrong' };
    expect(() => validateTuningRecords(protocol, modified)).toThrow('Invalid tuning');
    modified[0] = { ...rows[0], seed: 'wrong' };
    expect(() => validateTuningRecords(protocol, modified)).toThrow('scheduled');
  });

  it('closes workers and preserves the completed prefix on interruption', async () => {
    const protocol = smallProtocol();
    const controller = new AbortController();
    controller.abort();
    const variant = calibrationVariants()[0];
    const create = jest.fn();
    await expect(
      runTuningVariant(protocol, 'grid', protocol.grid[0], variant.rules, {
        workerFactory: create,
        signal: controller.signal,
        write: async () => {},
      }),
    ).rejects.toThrow('interrupted');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('predeclared tuning selection', () => {
  const summary = (overrides: Partial<TuningSummary> = {}): TuningSummary => ({
    id: 'a',
    attempts: 30,
    instances: 15,
    feasible: 30,
    feasibleRate: 1,
    medianObjective: 0.1,
    balancedObjective: 0.1,
    balancedNutritionMape: 2,
    calorieMape: 1,
    macroMape: 3,
    costPln: 400,
    medianTimeMs: 100,
    medianGenerations: 80,
    medianConvergenceGeneration: 20,
    converged: 30,
    errors: 0,
    timeouts: 0,
    ...overrides,
  });
  it('compares weight variants using feasibility and actual nutrient error, never cross-weight Z or cost', () => {
    const a = summary({
      id: 'nutrition',
      balancedNutritionMape: 1,
      balancedObjective: 9,
      costPln: 600,
    });
    const b = summary({
      id: 'cheap',
      balancedNutritionMape: 2,
      balancedObjective: 0.001,
      costPln: 200,
    });
    expect(selectCalibration([b, a]).id).toBe('nutrition');
    expect(selectCalibration([a, { ...b, feasibleRate: 0.9, balancedNutritionMape: 0 }]).id).toBe(
      'nutrition',
    );
    expect(
      selectCalibration([
        { ...a, id: 'a' },
        { ...a, id: 'z', costPln: 1 },
      ]).id,
    ).toBe('a');
  });
  it('ranks the fixed-weight grid by feasibility, balanced Z, then time', () => {
    const complete = summary({ id: 'complete', balancedObjective: 0.2 });
    expect(selectGrid([complete, summary({ feasibleRate: 0.9, balancedObjective: 0.01 })]).id).toBe(
      'complete',
    );
    expect(
      selectGrid([complete, summary({ id: 'better', balancedObjective: 0.1, medianTimeMs: 500 })])
        .id,
    ).toBe('better');
    expect(
      selectGrid([summary({ id: 'slow', medianTimeMs: 500 }), summary({ id: 'fast' })]).id,
    ).toBe('fast');
    expect(() => selectGrid([summary({ errors: 1 })])).toThrow('errors');
  });
  it('does not compute a cross-weight objective summary for calibration', async () => {
    const { rows } = await measuredPrefix();
    const calibration = summarizeVariant(rows, rows[0].variant);
    expect(calibration.balancedObjective).toBeNull();
    expect(calibration.balancedNutritionMape).not.toBeNull();
    expect(calibration.costPln).toBeGreaterThan(0);
  });
});

describe('shared optimizer defaults', () => {
  it('matches the published freeze and the complete compressed measurement evidence', async () => {
    const base = new URL('../../../benchmarks/tuning/', import.meta.url);
    const frozen = JSON.parse(await readFile(new URL('frozen.json', base), 'utf8'));
    const summary = JSON.parse(await readFile(new URL('summary.json', base), 'utf8'));
    expect(OPTIMIZER_DEFAULTS.frozen).toBe(true);
    expect(frozen).toEqual(OPTIMIZER_DEFAULTS);
    expect(summary.protocol.split).toBe('tuning');
    expect(summary.protocol.smoke).toBe(false);
    expect(summary.measurements).toBe(1920);
    expect(summary.grid).toHaveLength(48);
    expect(
      summary.grid.every(
        (row: TuningSummary) => row.attempts === 30 && row.instances === 15 && row.errors === 0,
      ),
    ).toBe(true);
    expect(selectGrid(summary.grid).id).toBe(summary.gridChoice);
    expect(summary.genetic).toEqual(DEFAULT_GENETIC_CONFIG);
    const evidence = gunzipSync(await readFile(new URL('evidence.jsonl.gz', base)));
    expect(createHash('sha256').update(evidence).digest('hex')).toBe(frozen.evidenceSha256);
  });
  it('uses one configuration in GA, benchmark, evaluator and the environment template', async () => {
    const config = defaultBenchmarkConfig();
    expect(config.genetic).toEqual(DEFAULT_GENETIC_CONFIG);
    expect(config.genetic).toEqual(OPTIMIZER_DEFAULTS.genetic);
    expect(config.rules).toEqual(DEFAULT_OPTIMIZER_RULES);
    expect(config.configurationId).toBe(OPTIMIZER_DEFAULTS.configurationId);
    const template = await readFile(new URL('../../../.env.example', import.meta.url), 'utf8');
    const env = Object.fromEntries(
      template
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line) => {
          const separator = line.indexOf('=');
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
    expect(loadOptimizerRules(env)).toEqual(DEFAULT_OPTIMIZER_RULES);
    expect(Number(env.GA_POPULATION)).toBe(DEFAULT_GENETIC_CONFIG.populationSize);
    expect(Number(env.GA_CROSSOVER_RATE)).toBe(DEFAULT_GENETIC_CONFIG.crossoverRate);
    expect(Number(env.GA_MUTATION_RATE)).toBe(DEFAULT_GENETIC_CONFIG.mutationRate);
  });
});
