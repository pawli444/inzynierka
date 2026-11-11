import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  MEAL_SLOTS,
  type MealCategory,
  type OptimizerRules,
  type PlanEvaluation,
} from '../domain/types.ts';
import type { GeneticConfig } from '../optimizers/genetic-core.ts';
import type { OptimizerName, OptimizerStatus } from '../optimizers/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { benchmarkDataHash, benchmarkSolverInput, generateBenchmarkInstance } from './instances.ts';
import type { BenchmarkScenarioId } from './scenarios.ts';
import {
  createBenchmarkWorker,
  type BenchmarkWorker,
  type TimedOptimizerResult,
} from './worker-client.ts';
import { describe } from './report.ts';

export const TUNING_VERSION = 'i038-v1';
// Explicit pre-tuning controls: replaying the experiment never uses a future winner as its baseline.
export const TUNING_BASE_GENETIC: GeneticConfig = {
  populationSize: 150,
  maxGenerations: 500,
  crossoverRate: 0.85,
  mutationRate: 0.03,
  targetedMutationRate: 0.2,
  eliteCount: 3,
  tournamentSize: 3,
  stagnationGenerations: 60,
  penaltyWeight: 10,
  seed: 'nutriplan-ga',
};
export interface GridConfiguration {
  id: string;
  genetic: GeneticConfig;
}
export function geneticGrid(): GridConfiguration[] {
  return [50, 100, 150, 300].flatMap((populationSize) =>
    [0.7, 0.85, 0.95].flatMap((crossoverRate) =>
      [0.01, 0.03, 0.05, 0.1].map((mutationRate) => ({
        id: `p${populationSize}-c${Math.round(crossoverRate * 100)}-m${Math.round(mutationRate * 100)}`,
        genetic: { ...TUNING_BASE_GENETIC, populationSize, crossoverRate, mutationRate },
      })),
    ),
  );
}
export function calibrationVariants() {
  return [
    { name: 'start', weights: { calories: 0.5, cost: 0.2, macros: 0.3 } },
    { name: 'nutrition', weights: { calories: 0.45, cost: 0.1, macros: 0.45 } },
  ].flatMap(({ name, weights }) =>
    [
      {
        name: 'standard',
        calorieTolerance: 0.08,
        minimumProteinFactor: 0.85,
        maximumFatFactor: 1.15,
      },
      { name: 'strict', calorieTolerance: 0.06, minimumProteinFactor: 0.9, maximumFatFactor: 1.1 },
    ].map((bounds) => ({
      id: `${name}-${bounds.name}`,
      rules: {
        days: 7,
        slots: [...MEAL_SLOTS],
        maximumMealRepeats: 2,
        weights: { ...weights },
        calorieTolerance: bounds.calorieTolerance,
        minimumProteinFactor: bounds.minimumProteinFactor,
        maximumFatFactor: bounds.maximumFatFactor,
      } satisfies OptimizerRules,
    })),
  );
}

export interface TuningProtocol {
  version: string;
  split: 'tuning';
  masterSeed: string;
  smoke: boolean;
  timeLimitMs: number;
  hardTimeoutMs: number;
  warmups: number;
  instances: number;
  repeats: number;
  calibrationScenarios: BenchmarkScenarioId[];
  gridScenarios: BenchmarkScenarioId[];
  grid: GridConfiguration[];
  calibrationGenetic: GeneticConfig;
  calibrationSelection: string;
  gridSelection: string;
}
export function tuningProtocol(smoke = false): TuningProtocol {
  return {
    version: TUNING_VERSION,
    split: 'tuning',
    masterSeed: 'nutriplan-i038-v1',
    smoke,
    timeLimitMs: smoke ? 1000 : 4000,
    hardTimeoutMs: smoke ? 2000 : 5000,
    warmups: 3,
    instances: smoke ? 1 : 5,
    repeats: smoke ? 1 : 2,
    calibrationScenarios: ['S2', 'S4', 'S5', 'S6'],
    gridScenarios: ['S2', 'S5', 'S6'],
    grid: smoke
      ? geneticGrid()
          .slice(0, 2)
          .map((entry) => ({ ...entry, genetic: { ...entry.genetic, maxGenerations: 4 } }))
      : geneticGrid(),
    calibrationGenetic: { ...TUNING_BASE_GENETIC, ...(smoke ? { maxGenerations: 4 } : {}) },
    calibrationSelection:
      'Highest feasible rate, then lowest balanced mean of calorie/macro MAPE; ties by variant ID. Never compare Z across weights; cost is reported, not a tie-breaker.',
    gridSelection:
      'Highest feasible rate, then lowest balanced mean of per-instance median Z; ties by median solver time, then configuration ID. All weights/constraints fixed before grid.',
  };
}
export const tuningDigest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export type TuningStage = 'calibration' | 'grid';
export interface TuningCase {
  id: string;
  stage: TuningStage;
  variant: string;
  scenario: BenchmarkScenarioId;
  instanceIndex: number;
  repeat: number;
  algorithm: OptimizerName;
  seed: string;
}
export function tuningCases(
  protocol: TuningProtocol,
  stage: TuningStage,
  variant: string,
): TuningCase[] {
  if (protocol.split !== 'tuning') throw new Error('Tuning protocol must never use evaluation');
  const scenarios =
    stage === 'calibration' ? protocol.calibrationScenarios : protocol.gridScenarios;
  const algorithms: OptimizerName[] =
    stage === 'calibration' ? ['MILP', 'GENETIC', 'GREEDY'] : ['GENETIC'];
  return scenarios.flatMap((scenario) =>
    Array.from({ length: protocol.instances }, (_, instanceIndex) =>
      Array.from({ length: protocol.repeats }, (_, repeat) =>
        algorithms.map((algorithm) => {
          const tuple = [
            protocol.version,
            stage,
            variant,
            scenario,
            instanceIndex,
            repeat,
            algorithm,
          ];
          return {
            id: tuningDigest(tuple),
            stage,
            variant,
            scenario,
            instanceIndex,
            repeat,
            algorithm,
            // Common random numbers across parameter/rule variants, distinct from warmups and evaluation.
            seed: tuningDigest([
              protocol.masterSeed,
              'tuning',
              stage,
              scenario,
              instanceIndex,
              repeat,
            ]),
          };
        }),
      ).flat(),
    ).flat(),
  );
}

export interface TuningRecord extends TuningCase {
  protocolHash: string;
  instanceId: string;
  dataSeed: string;
  inputHash: string;
  rules: OptimizerRules;
  genetic: GeneticConfig;
  status: OptimizerStatus;
  feasible: boolean;
  solveTimeMs: number;
  timingKind: 'worker-wall' | 'watchdog-elapsed';
  warmups: number;
  generations: number | null;
  convergenceGeneration: number | null;
  stopReason: string | null;
  evaluation: PlanEvaluation | null;
  picks: Array<{ day: number; items: Array<{ slot: MealCategory; mealId: string }> }> | null;
  message: string | null;
}

function inputFor(protocol: TuningProtocol, task: TuningCase, rules: OptimizerRules) {
  const instance = generateBenchmarkInstance({
    scenarioId: task.scenario,
    split: protocol.split,
    instanceIndex: task.instanceIndex,
    masterSeed: protocol.masterSeed,
  });
  const input = benchmarkSolverInput(instance);
  input.rules = structuredClone(rules);
  if (
    instance.feasibility.kind !== 'WITNESS' ||
    !evaluatePlan(instance.feasibility.plan, input.profile, input.rules).feasible
  )
    throw new Error('Tuning rules invalidate the independent feasibility certificate');
  return { instance, input };
}

function checkedResult(
  outcome: TimedOptimizerResult,
  input: ReturnType<typeof benchmarkSolverInput>,
  algorithm: OptimizerName,
) {
  const result = outcome.result;
  if (
    result.algorithm !== algorithm ||
    !Number.isFinite(outcome.solveTimeMs) ||
    outcome.solveTimeMs < 0
  )
    throw new Error('Invalid algorithm or time from tuning worker');
  if (!result.plan) {
    if (result.feasible || ['FEASIBLE', 'OPTIMAL'].includes(result.status))
      throw new Error('Feasible tuning result without a plan');
    return null;
  }
  const canonical = new Map(input.mealPool.map((meal) => [meal.id, meal]));
  for (const day of result.plan.days)
    for (const { meal } of day.items) {
      if (JSON.stringify(canonical.get(meal.id)) !== JSON.stringify(meal))
        throw new Error('Foreign or modified tuning meal');
    }
  const evaluation = evaluatePlan(result.plan, input.profile, input.rules);
  if (!evaluation.feasible || !result.feasible || !['FEASIBLE', 'OPTIMAL'].includes(result.status))
    throw new Error('Invalid tuning candidate');
  return evaluation;
}

/** One warmed worker per configuration/method, reused across all tuning instances, strictly sequential. */
export async function runTuningVariant(
  protocol: TuningProtocol,
  stage: TuningStage,
  configuration: GridConfiguration,
  rules: OptimizerRules,
  {
    previous = [],
    write,
    signal,
    workerFactory = createBenchmarkWorker,
  }: {
    previous?: TuningRecord[];
    write: (row: TuningRecord) => Promise<void>;
    signal?: AbortSignal;
    workerFactory?: typeof createBenchmarkWorker;
  },
) {
  const tasks = tuningCases(protocol, stage, configuration.id);
  const byId = new Map(previous.map((row) => [row.id, row]));
  const algorithms: OptimizerName[] =
    stage === 'calibration' ? ['MILP', 'GENETIC', 'GREEDY'] : ['GENETIC'];
  for (const algorithm of algorithms) {
    let worker: BenchmarkWorker | undefined;
    let warmed = 0;
    try {
      for (const task of tasks.filter((task) => task.algorithm === algorithm)) {
        if (byId.has(task.id)) continue;
        if (signal?.aborted) throw new Error('Tuning interrupted; completed records are preserved');
        const { instance, input } = inputFor(protocol, task, rules);
        if (!worker) {
          worker = await workerFactory(algorithm, configuration.genetic);
          warmed = 0;
          for (let warmup = 0; warmup < protocol.warmups; warmup++) {
            if (signal?.aborted) throw new Error('Tuning interrupted during warmup');
            const outcome = await worker.solve(input.profile, input.mealPool, {
              rules: input.rules,
              seed: tuningDigest([protocol.masterSeed, 'warmup', stage, algorithm, warmup]),
              timeLimitMs: protocol.timeLimitMs,
              hardTimeoutMs: protocol.hardTimeoutMs,
            });
            if (outcome.workerLost || outcome.result.status === 'ERROR')
              throw new Error('Tuning warmup failed; resume after resolving the worker failure');
            warmed++;
          }
        }
        const started = performance.now();
        const outcome = await worker.solve(input.profile, input.mealPool, {
          rules: input.rules,
          seed: task.seed,
          timeLimitMs: protocol.timeLimitMs,
          hardTimeoutMs: protocol.hardTimeoutMs,
        });
        let evaluation: PlanEvaluation | null = null;
        let status = outcome.result.status;
        let message = outcome.result.message ?? null;
        try {
          evaluation = checkedResult(outcome, input, algorithm);
          if (status === 'INFEASIBLE')
            throw new Error('Solver claims infeasibility despite the verified certificate');
        } catch (error) {
          status = 'ERROR';
          evaluation = null;
          message = error instanceof Error ? error.message : String(error);
        }
        const diagnostics = outcome.result.diagnostics;
        const row: TuningRecord = {
          ...task,
          protocolHash: tuningDigest(protocol),
          instanceId: instance.id,
          dataSeed: instance.seed,
          inputHash: benchmarkDataHash({ ...input, meals: input.mealPool }),
          rules: structuredClone(rules),
          genetic: { ...configuration.genetic },
          status,
          feasible: evaluation !== null,
          solveTimeMs: Number.isFinite(outcome.solveTimeMs)
            ? outcome.solveTimeMs
            : performance.now() - started,
          timingKind: outcome.workerLost ? 'watchdog-elapsed' : 'worker-wall',
          warmups: warmed,
          generations: diagnostics?.generations ?? null,
          convergenceGeneration:
            diagnostics?.stopReason === 'STAGNATION' && diagnostics.generations !== undefined
              ? Math.max(0, diagnostics.generations - configuration.genetic.stagnationGenerations)
              : null,
          stopReason: diagnostics?.stopReason ?? null,
          evaluation,
          picks: evaluation
            ? outcome.result.plan!.days.map((day) => ({
                day: day.day,
                items: day.items.map(({ slot, meal }) => ({ slot, mealId: meal.id })),
              }))
            : null,
          message,
        };
        await write(row);
        if (outcome.workerLost) {
          await worker.close();
          worker = undefined;
        }
        if (status === 'ERROR') throw new Error(`Tuning worker error recorded: ${message}`);
      }
    } finally {
      await worker?.close();
    }
  }
}

export interface TuningSummary {
  id: string;
  attempts: number;
  instances: number;
  feasible: number;
  feasibleRate: number;
  medianObjective: number | null;
  balancedObjective: number | null;
  balancedNutritionMape: number | null;
  calorieMape: number | null;
  macroMape: number | null;
  costPln: number | null;
  medianTimeMs: number | null;
  medianGenerations: number | null;
  medianConvergenceGeneration: number | null;
  converged: number;
  errors: number;
  timeouts: number;
}
export function summarizeVariant(rows: TuningRecord[], id: string): TuningSummary {
  const feasibleRows = rows.filter((row) => row.feasible);
  const balanced = (metric: (evaluation: PlanEvaluation) => number) => {
    const groups = new Map<string, number[]>();
    for (const row of feasibleRows) {
      const key = `${row.scenario}/${row.algorithm}/${row.instanceId}`;
      const values = groups.get(key) ?? [];
      values.push(metric(row.evaluation!));
      groups.set(key, values);
    }
    const scenarios = new Map<string, number[]>();
    for (const [key, values] of groups) {
      const scenarioAlgorithm = key.split('/').slice(0, 2).join('/');
      const medians = scenarios.get(scenarioAlgorithm) ?? [];
      medians.push(describe(values).median!);
      scenarios.set(scenarioAlgorithm, medians);
    }
    return describe([...scenarios.values()].map((values) => describe(values).mean!)).mean;
  };
  const feasible = feasibleRows.length;
  const isGrid = rows[0]?.stage === 'grid';
  return {
    id,
    attempts: rows.length,
    instances: new Set(rows.map((row) => row.instanceId)).size,
    feasible,
    feasibleRate: rows.length ? feasible / rows.length : 0,
    medianObjective: isGrid
      ? describe(feasibleRows.map((row) => row.evaluation!.objectiveValue)).median
      : null,
    balancedObjective: isGrid ? balanced((value) => value.objectiveValue) : null,
    balancedNutritionMape: balanced((value) => (value.calorieMape + value.macroMape) / 2),
    calorieMape: balanced((value) => value.calorieMape),
    macroMape: balanced((value) => value.macroMape),
    costPln: balanced((value) => value.totalCost / 100),
    medianTimeMs: describe(
      rows.filter((row) => row.timingKind === 'worker-wall').map((row) => row.solveTimeMs),
    ).median,
    medianGenerations: describe(
      rows.flatMap((row) => (row.generations === null ? [] : [row.generations])),
    ).median,
    medianConvergenceGeneration: describe(
      rows.flatMap((row) =>
        row.convergenceGeneration === null ? [] : [row.convergenceGeneration],
      ),
    ).median,
    converged: rows.filter((row) => row.convergenceGeneration !== null).length,
    errors: rows.filter((row) => row.status === 'ERROR').length,
    timeouts: rows.filter((row) => row.status === 'TIMEOUT').length,
  };
}
export function selectCalibration(summaries: TuningSummary[]): TuningSummary {
  if (!summaries.length || summaries.some((entry) => entry.errors))
    throw new Error('Calibration is empty or contains errors');
  return [...summaries].sort(
    (a, b) =>
      b.feasibleRate - a.feasibleRate ||
      (a.balancedNutritionMape ?? Infinity) - (b.balancedNutritionMape ?? Infinity) ||
      a.id.localeCompare(b.id),
  )[0];
}
export function selectGrid(summaries: TuningSummary[]): TuningSummary {
  if (!summaries.length || summaries.some((entry) => entry.errors))
    throw new Error('Grid is empty or contains errors');
  return [...summaries].sort(
    (a, b) =>
      b.feasibleRate - a.feasibleRate ||
      (a.balancedObjective ?? Infinity) - (b.balancedObjective ?? Infinity) ||
      (a.medianTimeMs ?? Infinity) - (b.medianTimeMs ?? Infinity) ||
      a.id.localeCompare(b.id),
  )[0];
}

export function validateTuningRecords(
  protocol: TuningProtocol,
  rows: TuningRecord[],
  calibrationId?: string,
  complete = false,
) {
  const variants = calibrationVariants();
  const expected = new Map(
    [
      ...variants.flatMap((variant) => tuningCases(protocol, 'calibration', variant.id)),
      ...(calibrationId
        ? protocol.grid.flatMap((configuration) => tuningCases(protocol, 'grid', configuration.id))
        : []),
    ].map((task) => [task.id, task]),
  );
  const seen = new Set<string>();
  for (const row of rows) {
    const task = expected.get(row.id);
    if (!task || seen.has(row.id) || row.protocolHash !== tuningDigest(protocol))
      throw new Error('Unknown, duplicate or incompatible tuning record');
    for (const key of [
      'stage',
      'variant',
      'scenario',
      'instanceIndex',
      'repeat',
      'algorithm',
      'seed',
    ] as const)
      if (row[key] !== task[key]) throw new Error('Tuning record differs from its scheduled case');
    const rules = variants.find(
      (variant) => variant.id === (row.stage === 'calibration' ? row.variant : calibrationId),
    )!.rules;
    const genetic =
      row.stage === 'calibration'
        ? protocol.calibrationGenetic
        : protocol.grid.find((entry) => entry.id === row.variant)!.genetic;
    const { instance, input } = inputFor(protocol, task, rules);
    let reevaluated: PlanEvaluation | null = null;
    if (row.picks) {
      const meals = new Map(input.mealPool.map((meal) => [meal.id, meal]));
      reevaluated = evaluatePlan(
        {
          days: row.picks.map((day) => ({
            day: day.day,
            items: day.items.map(({ slot, mealId }) => {
              const meal = meals.get(mealId);
              if (!meal) throw new Error('Unknown meal in tuning evidence');
              return { slot, meal };
            }),
          })),
        },
        input.profile,
        input.rules,
      );
    }
    if (
      row.instanceId !== instance.id ||
      row.dataSeed !== instance.seed ||
      row.inputHash !== benchmarkDataHash({ ...input, meals: input.mealPool }) ||
      tuningDigest(row.rules) !== tuningDigest(rules) ||
      tuningDigest(row.genetic) !== tuningDigest(genetic) ||
      !Number.isFinite(row.solveTimeMs) ||
      row.solveTimeMs < 0 ||
      row.warmups !== protocol.warmups ||
      !['worker-wall', 'watchdog-elapsed'].includes(row.timingKind) ||
      ![
        'OPTIMAL',
        'FEASIBLE',
        'INFEASIBLE',
        'TIMEOUT',
        'NO_FEASIBLE_PLAN',
        'INSUFFICIENT_MEALS',
        'ERROR',
      ].includes(row.status) ||
      row.feasible !== ['OPTIMAL', 'FEASIBLE'].includes(row.status) ||
      row.feasible !== (row.evaluation !== null) ||
      row.feasible !== (row.picks !== null) ||
      tuningDigest(reevaluated) !== tuningDigest(row.evaluation) ||
      (row.evaluation && (!row.evaluation.feasible || row.evaluation.constraintViolations.length))
    )
      throw new Error('Invalid tuning record data, configuration or feasibility');
    if (
      (row.generations !== null &&
        (!Number.isSafeInteger(row.generations) ||
          row.generations < 0 ||
          row.generations > genetic.maxGenerations)) ||
      (row.convergenceGeneration !== null &&
        (row.stopReason !== 'STAGNATION' ||
          row.generations === null ||
          row.convergenceGeneration !==
            Math.max(0, row.generations - genetic.stagnationGenerations)))
    )
      throw new Error('Invalid generation count in tuning evidence');
    seen.add(row.id);
  }
  if (complete && seen.size !== expected.size)
    throw new Error(`Incomplete tuning evidence: ${seen.size}/${expected.size}`);
}

export function summarizeTuningStudy(protocol: TuningProtocol, rows: TuningRecord[]) {
  const calibrated = rows.filter((row) => row.stage === 'calibration');
  validateTuningRecords(protocol, calibrated, undefined, true);
  const calibration = calibrationVariants().map((variant) => ({
    ...summarizeVariant(
      calibrated.filter((row) => row.variant === variant.id),
      variant.id,
    ),
    rules: variant.rules,
  }));
  const calibrationChoice = selectCalibration(calibration).id;
  validateTuningRecords(protocol, rows, calibrationChoice, true);
  const rules = calibrationVariants().find((variant) => variant.id === calibrationChoice)!.rules;
  const grid = protocol.grid.map((configuration) => ({
    ...summarizeVariant(
      rows.filter((row) => row.stage === 'grid' && row.variant === configuration.id),
      configuration.id,
    ),
    genetic: configuration.genetic,
  }));
  const gridChoice = selectGrid(grid).id;
  return {
    calibration,
    calibrationChoice,
    rules,
    grid,
    gridChoice,
    genetic: protocol.grid.find((configuration) => configuration.id === gridChoice)!.genetic,
    calibrationByScenario: calibrationVariants().flatMap(({ id }) =>
      protocol.calibrationScenarios.flatMap((scenario) =>
        ['MILP', 'GENETIC', 'GREEDY'].map((algorithm) => ({
          scenario,
          algorithm,
          ...summarizeVariant(
            calibrated.filter(
              (row) =>
                row.variant === id && row.scenario === scenario && row.algorithm === algorithm,
            ),
            id,
          ),
        })),
      ),
    ),
  };
}
