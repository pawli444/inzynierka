export { evaluatePlan } from './evaluate-plan.ts';
export { DEFAULT_OPTIMIZER_RULES, loadOptimizerRules } from './config.ts';
export type {
  CandidateMeal,
  ConstraintViolation,
  DailyNutritionTotals,
  MealCategory,
  MealPlanCandidate,
  MealPlanDayCandidate,
  MealPlanItemCandidate,
  ObjectiveWeights,
  OptimizationProfile,
  OptimizerRules,
  PlanEvaluation,
} from '../domain/types.ts';
