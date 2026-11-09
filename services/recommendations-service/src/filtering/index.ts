export {
  InsufficientMealPoolError,
  assertMealPoolReady,
  cosineSimilarity,
  createFeatureContext,
  getCachedPreferenceVector,
  hardFilterMeals,
  mealFeatureVector,
  preferenceFeatureVector,
  selectMealPool,
} from './content-based.ts';
export type { FeatureContext, PoolSelectionOptions, PoolSelectionResult } from './content-based.ts';
