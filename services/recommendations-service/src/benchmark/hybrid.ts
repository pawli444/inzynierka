import { performance } from 'node:perf_hooks';
import { OPTIMIZER_DEFAULTS } from '../config/optimizer-defaults.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { GeneticOptimizer } from '../optimizers/genetic.ts';
import { MilpOptimizer } from '../optimizers/milp.ts';
import type { OptimizerOptions } from '../optimizers/types.ts';
import type { benchmarkSolverInput } from './instances.ts';

export const HYBRID_BUDGET = {
  totalMs: 4_000,
  geneticNativeMs: 800,
  geneticHardMs: 1_150,
  workerReserveMs: 250,
} as const;

export function solverBudget(hardTimeoutMs: number) {
  return {
    hardTimeoutMs,
    timeLimitMs: Math.max(1, hardTimeoutMs - HYBRID_BUDGET.workerReserveMs),
  };
}

export async function solveHybrid(
  { profile, mealPool, rules }: ReturnType<typeof benchmarkSolverInput>,
  seed: string,
  genetic: Pick<GeneticOptimizer, 'solve'> = new GeneticOptimizer({
    config: OPTIMIZER_DEFAULTS.genetic,
  }),
  milp: Pick<MilpOptimizer, 'solve'> = new MilpOptimizer(),
) {
  const startedAt = performance.now();
  const commonOptions: OptimizerOptions = { rules, seed };
  const ga = await genetic.solve(profile, mealPool, {
    ...commonOptions,
    timeLimitMs: HYBRID_BUDGET.geneticNativeMs,
    hardTimeoutMs: HYBRID_BUDGET.geneticHardMs,
  });
  const gaWallMs = performance.now() - startedAt;
  const gaEvaluation = ga.plan ? evaluatePlan(ga.plan, profile, rules) : null;
  const incumbent = gaEvaluation?.feasible ? gaEvaluation.objectiveValue : null;
  const remainingMs = Math.floor(HYBRID_BUDGET.totalMs - (performance.now() - startedAt));
  const milpBudget = remainingMs > HYBRID_BUDGET.workerReserveMs ? solverBudget(remainingMs) : null;
  const cutoff = incumbent === null || milpBudget === null ? null : incumbent + 1e-7;
  const milpStartedAt = performance.now();
  const exact = milpBudget
    ? await milp.solve(profile, mealPool, {
        ...commonOptions,
        ...milpBudget,
        objectiveUpperBound: cutoff ?? undefined,
      })
    : null;
  const milpWallMs = exact ? performance.now() - milpStartedAt : null;
  const exactObjective = exact?.feasible ? exact.evaluation?.objectiveValue : undefined;
  const useIncumbent =
    incumbent !== null && (exactObjective === undefined || incumbent < exactObjective);
  const result = useIncumbent
    ? { ...ga, status: 'FEASIBLE' as const, feasible: true, evaluation: gaEvaluation }
    : (exact ?? ga);

  return { result, ga, gaWallMs, cutoff, exact, milpWallMs, milpBudget };
}
