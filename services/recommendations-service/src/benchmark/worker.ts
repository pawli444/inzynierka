import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import createGlpk from 'glpk.js/node';
import { GreedyOptimizer } from '../optimizers/greedy.ts';
import { MilpOptimizer } from '../optimizers/milp.ts';
import {
  createGeneticContext,
  runGeneticAlgorithm,
  type GeneticConfig,
} from '../optimizers/genetic-core.ts';
import { prepareMilpMealPool, proveSimpleInfeasibility } from '../optimizers/milp-model.ts';
import type { OptimizerName, OptimizerOptions, OptimizerResult } from '../optimizers/types.ts';
import type { CandidateMeal, OptimizationProfile } from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';

interface SolveRequest {
  id: number;
  profile: OptimizationProfile;
  mealPool: CandidateMeal[];
  options: OptimizerOptions;
}

const { algorithm, genetic } = workerData as { algorithm: OptimizerName; genetic: GeneticConfig };

async function initialize() {
  // Load WASM once. Warmups and measured runs use this same runtime and worker.
  const glpk = algorithm === 'MILP' ? await createGlpk() : null;
  const optimizer =
    algorithm === 'MILP'
      ? new MilpOptimizer({
          runWorker: async (problem, options) => ({
            result: glpk!.solve(problem, options),
            watchdogTimedOut: false,
          }),
        })
      : new GreedyOptimizer();

  parentPort!.on('message', async (request: SolveRequest) => {
    const started = performance.now();
    try {
      let result: OptimizerResult;
      if (algorithm !== 'GENETIC') {
        result = await optimizer.solve(request.profile, request.mealPool, request.options);
      } else {
        const rules = request.options.rules ?? DEFAULT_OPTIMIZER_RULES;
        const meals = prepareMilpMealPool(request.mealPool, request.profile);
        const proof = proveSimpleInfeasibility(meals, request.profile, rules);
        if (proof) {
          result = {
            algorithm,
            status: 'INFEASIBLE',
            plan: null,
            feasible: false,
            evaluation: null,
            solveTimeMs: performance.now() - started,
            message: proof.message,
          };
        } else {
          const context = createGeneticContext(meals, request.profile, rules, {
            ...genetic,
            seed: request.options.seed,
            timeLimitMs: request.options.timeLimitMs,
          });
          const run = runGeneticAlgorithm(context);
          result = {
            algorithm,
            status: run.plan
              ? 'FEASIBLE'
              : run.stopReason === 'DEADLINE'
                ? 'TIMEOUT'
                : 'NO_FEASIBLE_PLAN',
            plan: run.plan,
            feasible: run.plan !== null,
            evaluation: run.evaluation,
            solveTimeMs: run.solveTimeMs,
            diagnostics: {
              generations: run.generations,
              stopReason: run.stopReason,
              seed: run.seed,
              convergenceHistory: run.history,
            },
          };
        }
      }
      parentPort!.postMessage({ id: request.id, result, solveTimeMs: performance.now() - started });
    } catch (error) {
      const solveTimeMs = performance.now() - started;
      parentPort!.postMessage({
        id: request.id,
        solveTimeMs,
        result: {
          algorithm,
          status: 'ERROR',
          plan: null,
          feasible: false,
          evaluation: null,
          solveTimeMs,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });
  parentPort!.postMessage({ ready: true });
}

initialize().catch((error: unknown) => {
  parentPort!.postMessage({ startupError: error instanceof Error ? error.message : String(error) });
});
