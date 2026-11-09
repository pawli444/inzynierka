export { GreedyOptimizer, SLOT_CALORIE_SHARES } from './greedy.ts';
export {
  compareIndividuals,
  convergenceHistoryToCsv,
  createGeneticContext,
  decodeChromosome,
  DEFAULT_GENETIC_CONFIG,
  evaluateChromosome,
  mutateChromosome,
  runGeneticAlgorithm,
  tournamentSelect,
  uniformCrossover,
} from './genetic-core.ts';
export type {
  ConvergencePoint,
  GeneticConfig,
  GeneticContext,
  GeneticIndividual,
  GeneticRunResult,
} from './genetic-core.ts';
export { GeneticOptimizer } from './genetic.ts';
export type { GeneticOptimizerOptions } from './genetic.ts';
export {
  buildMilpModel,
  mapMilpSolution,
  prepareMilpMealPool,
  proveSimpleInfeasibility,
} from './milp-model.ts';
export type {
  BuiltMilpModel,
  MilpAssignment,
  MilpModelStats,
  ProvenInfeasibility,
} from './milp-model.ts';
export { MilpOptimizer } from './milp.ts';
export type { MilpLogEntry, MilpOptimizerDependencies } from './milp.ts';
export { solveMilpInWorker } from './milp-worker.ts';
export type { WorkerRunOptions, WorkerSolveOutcome } from './milp-worker.ts';
export {
  createOptimizer,
  optimizeWithCascade,
  OptimizerInfeasibleError,
  OptimizerTimeoutError,
  parseOptimizerStrategy,
  resolveOptimizerStrategy,
} from './strategy.ts';
export type {
  OptimizationAttempt,
  OptimizationCascadeDependencies,
  OptimizationCascadeOptions,
  OptimizationOutcome,
  OptimizerStrategy,
  RequestRole,
} from './strategy.ts';
export type {
  Optimizer,
  OptimizerDiagnostics,
  OptimizerName,
  OptimizerOptions,
  OptimizerResult,
  OptimizerStatus,
} from './types.ts';
