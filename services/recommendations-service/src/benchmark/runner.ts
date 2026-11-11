import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { MealPlanCandidate } from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { selectMealPool } from '../filtering/content-based.ts';
import { DEFAULT_GENETIC_CONFIG } from '../optimizers/genetic-core.ts';
import { DEFAULT_OPTIMIZER_RULES, loadOptimizerRules } from '../evaluation/config.ts';
import { OPTIMIZER_DEFAULTS } from '../config/optimizer-defaults.ts';
import { MEAL_SLOTS } from '../domain/types.ts';
import type { OptimizerName, OptimizerOptions } from '../optimizers/types.ts';
import { benchmarkDataHash, benchmarkSolverInput, generateBenchmarkInstance } from './instances.ts';
import { BENCHMARK_SCENARIOS } from './scenarios.ts';
import type {
  BenchmarkConfig,
  BenchmarkEnvironment,
  BenchmarkRecord,
  BenchmarkSink,
} from './types.ts';
import {
  createBenchmarkWorker,
  type BenchmarkWorker,
  type TimedOptimizerResult,
} from './worker-client.ts';

export const BENCHMARK_ALGORITHMS: readonly OptimizerName[] = ['MILP', 'GENETIC', 'GREEDY'];

export function defaultBenchmarkConfig(): BenchmarkConfig {
  return {
    scenarios: BENCHMARK_SCENARIOS.map(({ id }) => id),
    split: 'tuning',
    instancesPerScenario: 5,
    runs: 30,
    warmups: 3,
    timeLimitMs: 10_000,
    hardTimeoutMs: 11_000,
    masterSeed: 'nutriplan-benchmark-v1',
    purpose: 'pilot',
    poolMode: 'full',
    genetic: { ...DEFAULT_GENETIC_CONFIG },
    rules: structuredClone(DEFAULT_OPTIMIZER_RULES),
    configurationId: OPTIMIZER_DEFAULTS.configurationId,
  };
}

export function validateBenchmarkConfig(config: BenchmarkConfig): void {
  const ids = new Set(BENCHMARK_SCENARIOS.map(({ id }) => id));
  if (
    !config.scenarios.length ||
    new Set(config.scenarios).size !== config.scenarios.length ||
    config.scenarios.some((id) => !ids.has(id))
  )
    throw new Error('Select unique scenarios from S1–S10');
  if (
    !['tuning', 'evaluation'].includes(config.split) ||
    !['pilot', 'final', 'watchdog-check'].includes(config.purpose) ||
    !['full', 'top-n'].includes(config.poolMode)
  )
    throw new Error('Invalid benchmark split, purpose or pool mode');
  for (const [name, value, minimum] of [
    ['instancesPerScenario', config.instancesPerScenario, 1],
    ['runs', config.runs, 1],
    ['warmups', config.warmups, 3],
    ['timeLimitMs', config.timeLimitMs, 1000],
    ['hardTimeoutMs', config.hardTimeoutMs, 1],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < minimum)
      throw new Error(`${name} must be an integer >= ${minimum}`);
  }
  if (config.timeLimitMs % 1000 !== 0)
    throw new Error('timeLimitMs must be whole seconds, matching GLPK native resolution');
  if (config.purpose !== 'watchdog-check' && config.hardTimeoutMs < config.timeLimitMs + 1000)
    throw new Error('hardTimeoutMs must include at least 1000 ms beyond the native solver limit');
  if (!config.masterSeed.trim()) throw new Error('masterSeed cannot be empty');
  if (
    config.purpose === 'final' &&
    (config.split !== 'evaluation' || config.instancesPerScenario < 5 || config.runs < 30)
  )
    throw new Error('Final evaluation requires evaluation split, >=5 instances and >=30 runs');
  if (config.purpose === 'final') {
    const defaults = defaultBenchmarkConfig();
    if (
      config.poolMode !== 'full' ||
      ![4_000, 10_000].includes(config.timeLimitMs) ||
      JSON.stringify([...config.scenarios].sort()) !==
        JSON.stringify([...defaults.scenarios].sort()) ||
      config.configurationId !== defaults.configurationId ||
      JSON.stringify(config.genetic) !== JSON.stringify(defaults.genetic) ||
      JSON.stringify(config.rules) !== JSON.stringify(defaults.rules)
    )
      throw new Error(
        'Final evaluation requires S1–S10, full pool, 4s/10s and frozen I-038 configuration',
      );
  }
  const ga = config.genetic;
  if (config.rules) {
    const rules = config.rules;
    if (rules.days !== 7 || JSON.stringify(rules.slots) !== JSON.stringify(MEAL_SLOTS))
      throw new Error('Benchmark rules require seven days and five canonical slots');
    loadOptimizerRules({
      OBJECTIVE_WEIGHT_CALORIES: String(rules.weights.calories),
      OBJECTIVE_WEIGHT_COST: String(rules.weights.cost),
      OBJECTIVE_WEIGHT_MACROS: String(rules.weights.macros),
      CALORIE_TOLERANCE_PCT: String(rules.calorieTolerance * 100),
      MINIMUM_PROTEIN_FACTOR: String(rules.minimumProteinFactor),
      MAXIMUM_FAT_FACTOR: String(rules.maximumFatFactor),
      MAX_MEAL_REPEATS: String(rules.maximumMealRepeats),
    });
  }
  for (const [name, minimum] of [
    ['populationSize', 2],
    ['maxGenerations', 1],
    ['eliteCount', 0],
    ['tournamentSize', 1],
    ['stagnationGenerations', 1],
  ] as const) {
    if (!Number.isSafeInteger(ga[name]) || ga[name] < minimum)
      throw new Error(`Invalid genetic ${name}`);
  }
  for (const name of ['crossoverRate', 'mutationRate', 'targetedMutationRate'] as const) {
    if (!Number.isFinite(ga[name]) || ga[name] < 0 || ga[name] > 1)
      throw new Error(`Invalid genetic ${name}`);
  }
  if (
    ga.eliteCount >= ga.populationSize ||
    !Number.isFinite(ga.penaltyWeight) ||
    ga.penaltyWeight <= 0
  )
    throw new Error('Invalid genetic elitism or penalty');
}

function solverSeed(
  config: BenchmarkConfig,
  instanceId: string,
  phase: 'warmup' | 'measurement',
  index: number,
) {
  return createHash('sha256')
    .update(JSON.stringify([config.masterSeed, instanceId, phase, index]))
    .digest('hex');
}

function checkedEvaluation(
  plan: MealPlanCandidate,
  input: ReturnType<typeof benchmarkSolverInput>,
) {
  const canonical = new Map(input.mealPool.map((meal) => [meal.id, meal]));
  for (const day of plan.days) {
    for (const { meal } of day.items) {
      const original = canonical.get(meal.id);
      if (!original || JSON.stringify(original) !== JSON.stringify(meal))
        throw new Error('Returned plan includes a foreign or modified meal');
    }
  }
  return evaluatePlan(plan, input.profile, input.rules);
}

export interface BenchmarkProgress {
  completed: number;
  total: number;
  elapsedMs: number;
  estimatedRemainingMs: number;
  scenarioId: string;
  instanceIndex: number;
  algorithm: OptimizerName;
  phase: 'warmup' | 'measurement';
}

export async function runBenchmark(
  config: BenchmarkConfig,
  {
    sink,
    environment,
    sessionId = randomUUID(),
    workerFactory = createBenchmarkWorker,
    onProgress = () => undefined,
    signal,
  }: {
    sink: BenchmarkSink;
    environment: BenchmarkEnvironment;
    sessionId?: string;
    workerFactory?: typeof createBenchmarkWorker;
    onProgress?: (progress: BenchmarkProgress) => void;
    signal?: AbortSignal;
  },
) {
  validateBenchmarkConfig(config);
  let total =
    config.scenarios.length *
    config.instancesPerScenario *
    BENCHMARK_ALGORITHMS.length *
    (config.warmups + config.runs);
  const started = performance.now();
  let completed = 0;
  let measured = 0;
  let errors = 0;
  for (const scenarioId of config.scenarios) {
    for (let instanceIndex = 0; instanceIndex < config.instancesPerScenario; instanceIndex += 1) {
      const instance = generateBenchmarkInstance({
        scenarioId,
        split: config.split,
        instanceIndex,
        masterSeed: config.masterSeed,
      });
      const input = benchmarkSolverInput(instance);
      if (config.rules) {
        input.rules = structuredClone(config.rules);
        if (scenarioId === 'S10') input.rules.calorieTolerance = 0.03;
        if (
          instance.feasibility.kind === 'WITNESS' &&
          !evaluatePlan(instance.feasibility.plan, input.profile, input.rules).feasible
        )
          throw new Error('Configured benchmark rules invalidate the feasibility certificate');
      }
      if (config.poolMode === 'top-n')
        input.mealPool = selectMealPool(input.mealPool, input.profile, {
          seed: instance.seed,
          poolVersion: instance.dataHash,
          trim: true,
          rules: input.rules,
        }).meals;
      const inputHash = benchmarkDataHash({ ...input, meals: input.mealPool });
      for (const algorithm of BENCHMARK_ALGORITHMS) {
        let worker: BenchmarkWorker | undefined;
        let warmupCompleted = 0;
        let warmupIndex = 0;
        const solve = async (
          phase: 'warmup' | 'measurement',
          index: number,
        ): Promise<TimedOptimizerResult> => {
          if (signal?.aborted)
            throw new Error('Benchmark interrupted; completed rows are preserved');
          if (!worker) worker = await workerFactory(algorithm, config.genetic);
          const options: OptimizerOptions = {
            rules: input.rules,
            seed: solverSeed(config, instance.id, phase, index),
            timeLimitMs: config.timeLimitMs,
            hardTimeoutMs: config.hardTimeoutMs,
          };
          const outcome = await worker.solve(input.profile, input.mealPool, options);
          if (outcome.workerLost) {
            await worker.close();
            worker = undefined;
            warmupCompleted = 0;
          }
          completed += 1;
          const elapsedMs = performance.now() - started;
          onProgress({
            completed,
            total,
            elapsedMs,
            estimatedRemainingMs: (elapsedMs / completed) * (total - completed),
            scenarioId,
            instanceIndex,
            algorithm,
            phase,
          });
          return outcome;
        };
        const warmUp = async () => {
          for (let warmup = 0; warmup < config.warmups; warmup += 1) {
            const outcome = await solve('warmup', warmupIndex++);
            if (!outcome.workerLost && outcome.result.status !== 'ERROR') warmupCompleted += 1;
          }
        };
        try {
          await warmUp();
          for (let runIndex = 0; runIndex < config.runs; runIndex += 1) {
            if (!worker && runIndex > 0) {
              total += config.warmups;
              await warmUp();
            }
            const warmCount = warmupCompleted;
            const outcome = await solve('measurement', runIndex);
            const { result } = outcome;
            let status = result.status;
            let message = result.message ?? null;
            let evaluation = null;
            try {
              if (result.algorithm !== algorithm)
                throw new Error('Optimizer reported an unexpected algorithm');
              if (!Number.isFinite(outcome.solveTimeMs) || outcome.solveTimeMs < 0)
                throw new Error('Invalid optimizer timing');
              if (result.plan) {
                const checked = checkedEvaluation(result.plan, input);
                if (
                  !checked.feasible ||
                  !result.feasible ||
                  !['FEASIBLE', 'OPTIMAL'].includes(result.status)
                )
                  throw new Error('Optimizer returned an inconsistent or infeasible candidate');
                evaluation = checked;
              } else if (result.feasible || ['FEASIBLE', 'OPTIMAL'].includes(result.status))
                throw new Error('Optimizer claimed feasibility without a candidate');
              if (
                status === 'INFEASIBLE' &&
                instance.feasibility.kind === 'WITNESS' &&
                config.poolMode === 'full'
              )
                throw new Error(
                  'Optimizer reported infeasibility for an instance with a verified witness',
                );
            } catch (error) {
              status = 'ERROR';
              evaluation = null;
              message = error instanceof Error ? error.message : String(error);
            }
            if (status === 'ERROR') errors += 1;
            const record: BenchmarkRecord = {
              id: randomUUID(),
              sessionId,
              createdAt: new Date().toISOString(),
              purpose: config.purpose,
              scenarioId,
              split: config.split,
              instanceId: instance.id,
              instanceIndex,
              algorithm,
              runIndex,
              dataSeed: instance.seed,
              solverSeed: solverSeed(config, instance.id, 'measurement', runIndex),
              generatorVersion: instance.generatorVersion,
              dataHash: instance.dataHash,
              inputHash,
              menuSize: instance.meals.length,
              poolSize: input.mealPool.length,
              poolMode: config.poolMode,
              timeLimitMs: config.timeLimitMs,
              hardTimeoutMs: config.hardTimeoutMs,
              status,
              feasible: evaluation !== null,
              solveTimeMs: Number.isFinite(outcome.solveTimeMs)
                ? outcome.solveTimeMs
                : outcome.transportTimeMs,
              timingKind: outcome.workerLost ? 'watchdog-elapsed' : 'worker-wall',
              nativeSolveTimeMs:
                outcome.workerLost || !Number.isFinite(result.solveTimeMs)
                  ? null
                  : result.solveTimeMs,
              transportTimeMs: outcome.transportTimeMs,
              warmupAttempts: config.warmups,
              warmupCompleted: warmCount,
              calorieMape: evaluation?.calorieMape ?? null,
              macroMape: evaluation?.macroMape ?? null,
              totalCost: evaluation?.totalCost ?? null,
              diversityScore: evaluation?.diversityScore ?? null,
              diversityEntropy: evaluation?.diversityEntropy ?? null,
              normalizedDiversityEntropy: evaluation?.normalizedDiversityEntropy ?? null,
              constraintViolations: evaluation ? evaluation.constraintViolations.length : null,
              objectiveValue: evaluation?.objectiveValue ?? null,
              message,
              config,
              environment,
              diagnostics: result.diagnostics ?? null,
            };
            await sink.write(record);
            measured += 1;
          }
        } finally {
          await worker?.close();
        }
      }
    }
  }
  return { sessionId, measured, errors, elapsedMs: performance.now() - started };
}
