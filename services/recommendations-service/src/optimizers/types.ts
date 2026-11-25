import type {
  CandidateMeal,
  MealCategory,
  MealPlanCandidate,
  OptimizationProfile,
  OptimizerRules,
  PlanEvaluation,
} from '../domain/types.ts';

export type OptimizerName = 'GREEDY' | 'MILP' | 'GENETIC';
export type OptimizerStatus =
  | 'FEASIBLE'
  | 'OPTIMAL'
  | 'INFEASIBLE'
  | 'INSUFFICIENT_MEALS'
  | 'NO_FEASIBLE_PLAN'
  | 'TIMEOUT'
  | 'ERROR';

export interface OptimizerOptions {
  rules?: OptimizerRules;
  seed?: string;
  timeLimitMs?: number;
  /** Emergency worker deadline; normally longer than the solver's native limit. */
  hardTimeoutMs?: number;
  fixedAssignments?: readonly FixedAssignment[];
}

export interface FixedAssignment {
  day: number;
  slot: MealCategory;
  mealId: string;
}

export interface OptimizerDiagnostics {
  model?: {
    variables: number;
    binaryVariables: number;
    continuousVariables: number;
    constraints: number;
  };
  solverStatus?: number;
  solverTimeMs?: number;
  wallTimeMs?: number;
  rawObjective?: number;
  objectiveDifference?: number;
  generations?: number;
  stopReason?: string;
  seed?: string;
  convergenceHistory?: Array<{
    generation: number;
    /** Missing in CSV files produced before I-037. Never infer penalized fitness from Z. */
    bestFitness?: number;
    bestObjective: number;
    bestFeasibleObjective: number | null;
    averageFitness: number;
    feasibleCount: number;
  }>;
}

export interface OptimizerResult {
  algorithm: OptimizerName;
  status: OptimizerStatus;
  plan: MealPlanCandidate | null;
  solveTimeMs: number;
  feasible: boolean;
  evaluation: PlanEvaluation | null;
  message?: string;
  diagnostics?: OptimizerDiagnostics;
}

export interface Optimizer {
  readonly name: OptimizerName;
  solve(
    profile: OptimizationProfile,
    mealPool: readonly CandidateMeal[],
    options?: OptimizerOptions,
  ): Promise<OptimizerResult>;
}
