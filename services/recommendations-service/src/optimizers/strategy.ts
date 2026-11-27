import { performance } from 'node:perf_hooks';
import { AppError, ForbiddenError } from '@nutriplan/common';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import type { PoolSelectionResult } from '../filtering/content-based.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { GENERATION_POLICY } from '../config/generation-policy.ts';
import { DayMenuMilpOptimizer } from './day-menu-milp.ts';
import { GeneticOptimizer } from './genetic.ts';
import { GreedyOptimizer } from './greedy.ts';
import { MilpOptimizer } from './milp.ts';
import type {
  FixedAssignment,
  Optimizer,
  OptimizerName,
  OptimizerOptions,
  OptimizerResult,
} from './types.ts';
import { respectsFixedAssignments } from './fixed-assignments.ts';

export type OptimizerStrategy = 'milp' | 'genetic' | 'greedy';
export type RequestRole = 'CLIENT' | 'ADMIN' | 'COURIER';

export interface OptimizationAttempt {
  modelVariant?: 'ASSIGNMENT' | typeof GENERATION_POLICY.dayMenuMilp.modelVariant;
  algorithm: OptimizerName;
  pool: 'TOP_N' | 'FULL';
  status: OptimizerResult['status'];
  solveTimeMs: number;
}

export interface OptimizationOutcome {
  result: OptimizerResult;
  attempts: OptimizationAttempt[];
  fallbackUsed: boolean;
  pool: 'TOP_N' | 'FULL';
}

export class OptimizerTimeoutError extends AppError {
  constructor(attempts: readonly OptimizationAttempt[]) {
    super('No feasible plan was found before the generation deadline', {
      statusCode: 504,
      code: 'OPTIMIZER_TIMEOUT',
      details: { attempts },
    });
  }
}

export class OptimizerInfeasibleError extends AppError {
  constructor(message: string, attempts: readonly OptimizationAttempt[]) {
    super(message, {
      statusCode: 422,
      code: 'OPTIMIZER_INFEASIBLE',
      details: { attempts },
    });
  }
}

export function parseOptimizerStrategy(value: string | undefined): OptimizerStrategy {
  const strategy = (value ?? 'genetic').toLowerCase();
  if (strategy === 'milp' || strategy === 'genetic' || strategy === 'greedy') return strategy;
  throw new Error(`OPTIMIZER_STRATEGY must be milp, genetic, or greedy; received ${value}`);
}

export function createOptimizer(strategy: OptimizerStrategy): Optimizer {
  if (strategy === 'milp') return new MilpOptimizer();
  if (strategy === 'genetic') return new GeneticOptimizer();
  return new GreedyOptimizer();
}

export function resolveOptimizerStrategy({
  configured,
  requested,
  role,
}: {
  configured: OptimizerStrategy;
  requested?: OptimizerStrategy;
  role?: RequestRole;
}) {
  if (!requested) return configured;
  if (role !== 'ADMIN') {
    throw new ForbiddenError('Only ADMIN can override the optimizer strategy');
  }
  return requested;
}

export interface OptimizationCascadeOptions {
  configuredStrategy?: OptimizerStrategy;
  requestedStrategy?: OptimizerStrategy;
  role?: RequestRole;
  fallbackEnabled?: boolean;
  totalTimeLimitMs?: number;
  /** Override for the HTTP runtime only; direct solver/benchmark defaults stay intact. */
  milpAttemptLimitMs?: number;
  tryDayMenuMilp?: boolean;
  seed?: string;
  rules?: OptimizerRules;
  fixedAssignments?: readonly FixedAssignment[];
}

export interface OptimizationCascadeDependencies {
  observeAttempt?: (attempt: OptimizationAttempt, wallTimeMs: number) => void;
  factory?: (strategy: OptimizerStrategy) => Optimizer;
  now?: () => number;
  log?: (entry: {
    event: 'optimizer_attempt' | 'optimizer_fallback';
    attempt?: OptimizationAttempt;
    from?: OptimizerName;
    to?: OptimizerName;
  }) => void;
}

const strategyName = (strategy: OptimizerStrategy): OptimizerName =>
  strategy === 'milp' ? 'MILP' : strategy === 'genetic' ? 'GENETIC' : 'GREEDY';

function fallbackOrder(primary: OptimizerStrategy): OptimizerStrategy[] {
  if (primary === 'milp') return ['milp', 'genetic', 'greedy'];
  if (primary === 'genetic') return ['genetic', 'milp', 'greedy'];
  return ['greedy'];
}

function samePool(left: readonly CandidateMeal[], right: readonly CandidateMeal[]) {
  if (left.length !== right.length) return false;
  const ids = new Set(left.map(({ id }) => id));
  return right.every(({ id }) => ids.has(id));
}

export async function optimizeWithCascade(
  profile: OptimizationProfile,
  selection: PoolSelectionResult,
  options: OptimizationCascadeOptions = {},
  dependencies: OptimizationCascadeDependencies = {},
): Promise<OptimizationOutcome> {
  if (selection.status !== 'READY') {
    throw new OptimizerInfeasibleError(
      `Insufficient meals in: ${selection.insufficientCategories.join(', ')}`,
      [],
    );
  }
  const now = dependencies.now ?? performance.now.bind(performance);
  const factory = dependencies.factory ?? createOptimizer;
  const totalTimeLimitMs = options.totalTimeLimitMs ?? 8_000;
  if (!Number.isFinite(totalTimeLimitMs) || totalTimeLimitMs <= 0)
    throw new RangeError('totalTimeLimitMs must be positive');
  const milpAttemptLimitMs = options.milpAttemptLimitMs ?? 4_000;
  if (!Number.isFinite(milpAttemptLimitMs) || milpAttemptLimitMs <= 0 || milpAttemptLimitMs > 4_000)
    throw new RangeError('milpAttemptLimitMs must be in (0, 4000]');
  const fallbackEnabled = options.fallbackEnabled ?? true;
  const configured =
    options.configuredStrategy ?? parseOptimizerStrategy(process.env.OPTIMIZER_STRATEGY);
  const preferred = resolveOptimizerStrategy({
    configured,
    requested: options.requestedStrategy,
    role: options.role,
  });
  const fixed = options.fixedAssignments ?? [];
  // Greedy and sampled day menus cannot enforce assignments to a specific date and slot.
  const primary = fixed.length && preferred === 'greedy' ? 'genetic' : preferred;
  const startedAt = now();
  const deadline = startedAt + totalTimeLimitMs;
  const attempts: OptimizationAttempt[] = [];
  const pools: Array<{ name: 'TOP_N' | 'FULL'; meals: CandidateMeal[] }> = [
    {
      name: samePool(selection.meals, selection.fullPool) ? 'FULL' : 'TOP_N',
      meals: selection.meals,
    },
  ];
  if (!samePool(selection.meals, selection.fullPool)) {
    pools.push({ name: 'FULL', meals: selection.fullPool });
  }

  const strategies = (fallbackEnabled ? fallbackOrder(primary) : [primary]).filter(
    (strategy) => !fixed.length || strategy !== 'greedy',
  );
  let previousAlgorithm: OptimizerName | undefined;
  for (const [strategyIndex, strategy] of strategies.entries()) {
    const optimizer = factory(strategy);
    if (strategyIndex > 0 && previousAlgorithm) {
      dependencies.log?.({
        event: 'optimizer_fallback',
        from: previousAlgorithm,
        to: optimizer.name,
      });
    }
    const strategyPools = strategyIndex === 0 ? pools : [pools.at(-1)!];
    const runs = strategyPools.map((pool) => ({ pool, solver: optimizer, restricted: false }));
    if (
      !fixed.length &&
      options.tryDayMenuMilp &&
      strategyIndex === 0 &&
      strategy === 'milp' &&
      fallbackEnabled
    ) {
      runs.unshift({ pool: pools[0], solver: new DayMenuMilpOptimizer(), restricted: true });
    }
    for (const { pool, solver, restricted } of runs) {
      const remainingMs = deadline - now();
      if (remainingMs <= 0) throw new OptimizerTimeoutError(attempts);
      const solverBudgetMs =
        optimizer.name === 'GREEDY'
          ? remainingMs
          : Math.min(
              optimizer.name === 'MILP' ? milpAttemptLimitMs : fixed.length ? 1_500 : 4_000,
              remainingMs,
            );
      const solverOptions: OptimizerOptions = {
        rules: options.rules,
        seed: options.seed,
        timeLimitMs: solverBudgetMs,
        hardTimeoutMs: remainingMs,
        ...(fixed.length && { fixedAssignments: fixed }),
      };
      const attemptStartedAt = dependencies.observeAttempt ? now() : 0;
      let result: OptimizerResult;
      try {
        result = await solver.solve(profile, pool.meals, solverOptions);
        if (result.plan) {
          const canonical = new Map(pool.meals.map((meal) => [meal.id, meal]));
          for (const day of result.plan.days) {
            for (const item of day.items) {
              const original = canonical.get(item.meal.id);
              if (!original || JSON.stringify(original) !== JSON.stringify(item.meal))
                throw new Error('Optimizer returned a foreign or modified meal');
            }
          }
          const evaluation = evaluatePlan(
            result.plan,
            profile,
            options.rules ?? DEFAULT_OPTIMIZER_RULES,
          );
          const keepSelectedMeals = respectsFixedAssignments(result.plan, fixed);
          result = { ...result, evaluation, feasible: evaluation.feasible };
          if (
            !evaluation.feasible ||
            !keepSelectedMeals ||
            !['FEASIBLE', 'OPTIMAL'].includes(result.status)
          )
            result = { ...result, plan: null, feasible: false, status: 'NO_FEASIBLE_PLAN' };
        }
      } catch (error) {
        result = {
          algorithm: optimizer.name,
          status: 'ERROR',
          plan: null,
          feasible: false,
          evaluation: null,
          solveTimeMs: 0,
          message: error instanceof Error ? error.message : String(error),
        };
      }
      const attempt: OptimizationAttempt = {
        ...(solver.name === 'MILP'
          ? {
              modelVariant: restricted
                ? GENERATION_POLICY.dayMenuMilp.modelVariant
                : ('ASSIGNMENT' as const),
            }
          : {}),
        algorithm: result.algorithm,
        pool: pool.name,
        status: result.status,
        solveTimeMs: result.solveTimeMs,
      };
      attempts.push(attempt);
      dependencies.observeAttempt?.(attempt, Math.max(0, now() - attemptStartedAt));
      dependencies.log?.({ event: 'optimizer_attempt', attempt });
      if (now() >= deadline) throw new OptimizerTimeoutError(attempts);
      if (result.feasible && result.plan && result.evaluation?.feasible) {
        return {
          result,
          attempts,
          fallbackUsed: attempts.length > 1,
          pool: pool.name,
        };
      }
      if (!restricted && result.status === 'INFEASIBLE' && pool.name === 'FULL') {
        throw new OptimizerInfeasibleError(
          result.message ?? 'The full filtered meal pool is infeasible',
          attempts,
        );
      }
      if (!fallbackEnabled) break;
    }
    previousAlgorithm = strategyName(strategy);
  }
  throw new OptimizerTimeoutError(attempts);
}
