export const MEAL_SLOTS = ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'] as const;

export type MealCategory = (typeof MEAL_SLOTS)[number];

export interface CandidateMeal {
  id: string;
  name: string;
  category: MealCategory;
  pricePln: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  allergenCodes: string[];
  dietTags?: string[];
  ingredientCodes?: string[];
  isAvailable?: boolean;
  version?: number;
}

export interface MealPlanItemCandidate {
  slot: MealCategory;
  meal: CandidateMeal;
}

export interface MealPlanDayCandidate {
  day: number;
  items: MealPlanItemCandidate[];
}

/** Solver-independent representation shared by greedy, MILP, GA, and the evaluator. */
export interface MealPlanCandidate {
  days: MealPlanDayCandidate[];
}

export interface OptimizationProfile {
  targetCalories: number;
  targetProteinG: number;
  targetCarbsG: number;
  targetFatG: number;
  weeklyBudgetPln: number;
  excludedAllergens: string[];
  requiredDietTags?: string[];
  dislikedIngredientCodes?: string[];
  preferredMealIds?: string[];
}

export interface ObjectiveWeights {
  calories: number;
  cost: number;
  macros: number;
}

export interface OptimizerRules {
  days: number;
  slots: readonly MealCategory[];
  calorieTolerance: number;
  minimumProteinFactor: number;
  maximumFatFactor: number;
  maximumMealRepeats: number;
  weights: ObjectiveWeights;
}

export type Constraint = 'C1' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8' | 'C9';

export interface ConstraintViolation {
  constraint: Constraint;
  code: string;
  message: string;
  /** Normalized distance from the relevant limit; structural violations use a count. */
  magnitude: number;
  day?: number;
  slot?: MealCategory;
  mealId?: string;
  actual?: number;
  limit?: number;
}

export interface DailyNutritionTotals {
  day: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  costPln: number;
}

export interface PlanEvaluation {
  calorieMape: number;
  macroMape: number;
  totalCost: number;
  diversityScore: number;
  diversityEntropy: number;
  normalizedDiversityEntropy: number;
  uniqueMeals: number;
  totalSlots: number;
  constraintViolations: ConstraintViolation[];
  feasible: boolean;
  objectiveValue: number;
  dailyTotals: DailyNutritionTotals[];
}
