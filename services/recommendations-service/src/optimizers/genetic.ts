import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import type { CandidateMeal, OptimizationProfile } from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import type { GeneticConfig, GeneticRunResult } from './genetic-core.ts';
import { prepareMilpMealPool, proveSimpleInfeasibility } from './milp-model.ts';
import type { Optimizer, OptimizerOptions, OptimizerResult } from './types.ts';

interface GeneticWorkerMessage {
  ok: boolean;
  result?: GeneticRunResult;
  error?: string;
}

export interface GeneticOptimizerOptions {
  config?: Partial<GeneticConfig>;
}

export class GeneticOptimizer implements Optimizer {
  readonly name = 'GENETIC' as const;
  readonly #config: Partial<GeneticConfig>;

  constructor({ config = {} }: GeneticOptimizerOptions = {}) {
    this.#config = config;
  }

  async solve(
    profile: OptimizationProfile,
    mealPool: readonly CandidateMeal[],
    options: OptimizerOptions = {},
  ): Promise<OptimizerResult> {
    const startedAt = performance.now();
    const rules = options.rules ?? DEFAULT_OPTIMIZER_RULES;
    const timeLimitMs = options.timeLimitMs ?? 10_000;
    const hardTimeoutMs = options.hardTimeoutMs ?? timeLimitMs + 1_000;
    const meals = prepareMilpMealPool(mealPool, profile);
    const proof = proveSimpleInfeasibility(meals, profile, rules);
    if (proof) {
      return {
        algorithm: this.name,
        status: 'INFEASIBLE',
        plan: null,
        solveTimeMs: performance.now() - startedAt,
        feasible: false,
        evaluation: null,
        message: proof.message,
      };
    }

    return new Promise((resolve) => {
      const worker = new Worker(new URL('./genetic-worker.ts', import.meta.url), {
        workerData: {
          meals,
          profile,
          rules,
          fixedAssignments: options.fixedAssignments,
          config: {
            ...this.#config,
            seed: options.seed ?? this.#config.seed,
            timeLimitMs,
          },
        },
        execArgv: ['--import', 'tsx'],
      });
      let settled = false;
      const finish = (result: OptimizerResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        resolve(result);
      };
      const timer = setTimeout(
        () =>
          finish({
            algorithm: this.name,
            status: 'TIMEOUT',
            plan: null,
            solveTimeMs: performance.now() - startedAt,
            feasible: false,
            evaluation: null,
            message: `Genetic worker exceeded ${hardTimeoutMs} ms`,
          }),
        hardTimeoutMs,
      );
      worker.once('message', (message: GeneticWorkerMessage) => {
        if (!message.ok || !message.result) {
          finish({
            algorithm: this.name,
            status: 'ERROR',
            plan: null,
            solveTimeMs: performance.now() - startedAt,
            feasible: false,
            evaluation: null,
            message: message.error ?? 'Genetic worker failed',
          });
          return;
        }
        const run = message.result;
        if (!run.plan) {
          finish({
            algorithm: this.name,
            status: run.stopReason === 'DEADLINE' ? 'TIMEOUT' : 'NO_FEASIBLE_PLAN',
            plan: null,
            solveTimeMs: run.solveTimeMs,
            feasible: false,
            evaluation: run.bestCandidateEvaluation,
            message: `GA stopped due to ${run.stopReason} without a feasible plan`,
            diagnostics: {
              wallTimeMs: performance.now() - startedAt,
              generations: run.generations,
              stopReason: run.stopReason,
              seed: run.seed,
              convergenceHistory: run.history,
            },
          });
          return;
        }
        const evaluation = evaluatePlan(run.plan, profile, rules);
        finish({
          algorithm: this.name,
          status: evaluation.feasible ? 'FEASIBLE' : 'NO_FEASIBLE_PLAN',
          plan: evaluation.feasible ? run.plan : null,
          solveTimeMs: run.solveTimeMs,
          feasible: evaluation.feasible,
          evaluation,
          message: evaluation.feasible
            ? undefined
            : 'GA candidate failed independent C1-C9 evaluation',
          diagnostics: {
            wallTimeMs: performance.now() - startedAt,
            generations: run.generations,
            stopReason: run.stopReason,
            seed: run.seed,
            convergenceHistory: run.history,
          },
        });
      });
      worker.once('error', (error) =>
        finish({
          algorithm: this.name,
          status: 'ERROR',
          plan: null,
          solveTimeMs: performance.now() - startedAt,
          feasible: false,
          evaluation: null,
          message: error.message,
        }),
      );
    });
  }
}
