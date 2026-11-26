import { performance } from 'node:perf_hooks';
import type { CandidateMeal, OptimizationProfile } from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import {
  buildMilpModel,
  mapMilpSolution,
  prepareMilpMealPool,
  proveSimpleInfeasibility,
  type MilpModelStats,
} from './milp-model.ts';
import { solveMilpInWorker, type WorkerSolveOutcome } from './milp-worker.ts';
import type { Optimizer, OptimizerOptions, OptimizerResult } from './types.ts';

const GLP_UNDEF = 1;
const GLP_FEAS = 2;
const GLP_INFEAS = 3;
const GLP_NOFEAS = 4;
const GLP_OPT = 5;
const GLP_UNBND = 6;

export interface MilpLogEntry {
  event: 'milp_model_built' | 'milp_solved';
  model: MilpModelStats;
  timeLimitMs: number;
  wallTimeMs?: number;
  solverTimeMs?: number;
  solverStatus?: number;
}

export interface MilpOptimizerDependencies {
  log?: (entry: MilpLogEntry) => void;
  runWorker?: typeof solveMilpInWorker;
}

interface MilpOptions extends OptimizerOptions {
  objectiveUpperBound?: number;
}

export class MilpOptimizer implements Optimizer {
  readonly name = 'MILP' as const;
  readonly #log: (entry: MilpLogEntry) => void;
  readonly #runWorker: (
    ...parameters: Parameters<typeof solveMilpInWorker>
  ) => Promise<WorkerSolveOutcome>;

  constructor({
    log = () => undefined,
    runWorker = solveMilpInWorker,
  }: MilpOptimizerDependencies = {}) {
    this.#log = log;
    this.#runWorker = runWorker;
  }

  async solve(
    profile: OptimizationProfile,
    mealPool: readonly CandidateMeal[],
    options: MilpOptions = {},
  ): Promise<OptimizerResult> {
    const wallStartedAt = performance.now();
    const rules = options.rules ?? DEFAULT_OPTIMIZER_RULES;
    const timeLimitMs = options.timeLimitMs ?? 10_000;
    if (!Number.isFinite(timeLimitMs) || timeLimitMs <= 0) {
      throw new RangeError('timeLimitMs must be positive');
    }
    const hardTimeoutMs =
      options.hardTimeoutMs ?? (timeLimitMs <= 4_000 ? 8_000 : timeLimitMs + 1_000);

    try {
      const allowedMeals = prepareMilpMealPool(mealPool, profile);
      const proof = proveSimpleInfeasibility(allowedMeals, profile, rules);
      if (proof) {
        return {
          algorithm: this.name,
          status: 'INFEASIBLE',
          plan: null,
          solveTimeMs: performance.now() - wallStartedAt,
          feasible: false,
          evaluation: null,
          message: proof.message,
          diagnostics: { wallTimeMs: performance.now() - wallStartedAt },
        };
      }

      const model = buildMilpModel(
        allowedMeals,
        profile,
        rules,
        options.fixedAssignments,
        options.objectiveUpperBound,
      );
      this.#log({ event: 'milp_model_built', model: model.stats, timeLimitMs });
      const outcome = await this.#runWorker(
        model.problem,
        {
          msglev: 0,
          presol: true,
          tmlim: timeLimitMs / 1_000,
        },
        { hardTimeoutMs },
      );
      const wallTimeMs = performance.now() - wallStartedAt;
      if (outcome.watchdogTimedOut || !outcome.result) {
        return {
          algorithm: this.name,
          status: 'TIMEOUT',
          plan: null,
          solveTimeMs: wallTimeMs,
          feasible: false,
          evaluation: null,
          message: `MILP worker exceeded its hard deadline of ${hardTimeoutMs} ms`,
          diagnostics: { model: model.stats, wallTimeMs },
        };
      }

      const raw = outcome.result;
      const solverStatus = raw.result.status;
      const solverTimeMs = raw.time * 1_000;
      this.#log({
        event: 'milp_solved',
        model: model.stats,
        timeLimitMs,
        wallTimeMs,
        solverTimeMs,
        solverStatus,
      });
      const baseDiagnostics = {
        model: model.stats,
        solverStatus,
        solverTimeMs,
        wallTimeMs,
        ...(Number.isFinite(raw.result.z) ? { rawObjective: raw.result.z } : {}),
      };

      if (solverStatus === GLP_OPT || solverStatus === GLP_FEAS) {
        const plan = mapMilpSolution(model.assignments, raw.result.vars, rules);
        const evaluation = evaluatePlan(plan, profile, rules);
        if (!evaluation.feasible) {
          return {
            algorithm: this.name,
            status: 'NO_FEASIBLE_PLAN',
            plan: null,
            solveTimeMs: solverTimeMs,
            feasible: false,
            evaluation,
            message: 'GLPK candidate failed independent C1-C9 evaluation',
            diagnostics: baseDiagnostics,
          };
        }
        const objectiveDifference = Math.abs(evaluation.objectiveValue - raw.result.z);
        return {
          algorithm: this.name,
          status: solverStatus === GLP_OPT ? 'OPTIMAL' : 'FEASIBLE',
          plan,
          solveTimeMs: solverTimeMs,
          feasible: true,
          evaluation,
          diagnostics: { ...baseDiagnostics, objectiveDifference },
        };
      }

      if (solverStatus === GLP_NOFEAS) {
        return {
          algorithm: this.name,
          status: options.objectiveUpperBound === undefined ? 'INFEASIBLE' : 'NO_FEASIBLE_PLAN',
          plan: null,
          solveTimeMs: solverTimeMs,
          feasible: false,
          evaluation: null,
          message:
            options.objectiveUpperBound === undefined
              ? 'GLPK proved that constraints C1-C9 are jointly infeasible'
              : 'GLPK proved the model infeasible with the objective upper bound',
          diagnostics: baseDiagnostics,
        };
      }
      if (solverStatus === GLP_UNDEF) {
        return {
          algorithm: this.name,
          status: 'TIMEOUT',
          plan: null,
          solveTimeMs: solverTimeMs,
          feasible: false,
          evaluation: null,
          message: 'Native GLPK limit elapsed without a feasible incumbent',
          diagnostics: baseDiagnostics,
        };
      }
      return {
        algorithm: this.name,
        status: solverStatus === GLP_INFEAS ? 'NO_FEASIBLE_PLAN' : 'ERROR',
        plan: null,
        solveTimeMs: solverTimeMs,
        feasible: false,
        evaluation: null,
        message:
          solverStatus === GLP_INFEAS
            ? 'The current GLPK solution is infeasible; this is not proof that the model has no solution'
            : solverStatus === GLP_UNBND
              ? 'Unexpected unbounded MILP model'
              : `Unknown GLPK status ${solverStatus}`,
        diagnostics: baseDiagnostics,
      };
    } catch (error) {
      const wallTimeMs = performance.now() - wallStartedAt;
      return {
        algorithm: this.name,
        status: 'ERROR',
        plan: null,
        solveTimeMs: wallTimeMs,
        feasible: false,
        evaluation: null,
        message: error instanceof Error ? error.message : String(error),
        diagnostics: { wallTimeMs },
      };
    }
  }
}
