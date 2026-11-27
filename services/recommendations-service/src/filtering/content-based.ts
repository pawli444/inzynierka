import { createHash } from 'node:crypto';
import { AppError } from '@nutriplan/common';
import { DIET_TYPES } from '@nutriplan/contracts';
import {
  MEAL_SLOTS,
  type CandidateMeal,
  type MealCategory,
  type OptimizationProfile,
  type OptimizerRules,
} from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';

export interface FeatureContext {
  maxCalories: number;
  maxPricePln: number;
  mealsPerDay: number;
}

export interface PoolSelectionOptions {
  seed: string;
  poolVersion: string | number;
  trim?: boolean;
  maxPerCategory?: number;
  rules?: OptimizerRules;
  preferenceVector?: number[];
}

export interface PoolSelectionResult {
  status: 'READY' | 'INSUFFICIENT_MEALS';
  meals: CandidateMeal[];
  fullPool: CandidateMeal[];
  scores: Record<string, number>;
  minimumPerCategory: number;
  countsByCategory: Record<MealCategory, number>;
  insufficientCategories: MealCategory[];
  seed: string;
  poolVersion: string;
  selectionId: string;
}

export class InsufficientMealPoolError extends AppError {
  constructor(result: PoolSelectionResult) {
    super('Not enough allowed meals to build a weekly plan', {
      statusCode: 422,
      code: 'INSUFFICIENT_MEALS',
      details: {
        minimumPerCategory: result.minimumPerCategory,
        countsByCategory: result.countsByCategory,
        insufficientCategories: result.insufficientCategories,
      },
    });
  }
}

interface VectorCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
}

export function hardFilterMeals(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
): CandidateMeal[] {
  const allergens = new Set(profile.excludedAllergens);
  const disliked = new Set(profile.dislikedIngredientCodes ?? []);
  const requiredTags = profile.requiredDietTags ?? [];
  const unique = new Map<string, CandidateMeal>();

  for (const meal of [...meals].sort((left, right) => left.id.localeCompare(right.id))) {
    if (unique.has(meal.id) || meal.isAvailable === false) continue;
    if (meal.allergenCodes.some((code) => allergens.has(code))) continue;
    if (!requiredTags.every((tag) => meal.dietTags?.includes(tag))) continue;
    if (meal.ingredientCodes?.some((code) => disliked.has(code))) continue;
    unique.set(meal.id, meal);
  }
  return [...unique.values()];
}

export function createFeatureContext(
  meals: readonly CandidateMeal[],
  mealsPerDay: number = MEAL_SLOTS.length,
): FeatureContext {
  return {
    maxCalories: Math.max(1, ...meals.map(({ calories }) => calories)),
    maxPricePln: Math.max(1, ...meals.map(({ pricePln }) => pricePln)),
    mealsPerDay,
  };
}

export function mealFeatureVector(meal: CandidateMeal, context: FeatureContext): number[] {
  const calories = Math.max(1, meal.calories);
  const tags = new Set(meal.dietTags ?? []);
  return [
    meal.calories / context.maxCalories,
    (meal.proteinG * 4) / calories,
    (meal.carbsG * 4) / calories,
    (meal.fatG * 9) / calories,
    meal.pricePln / context.maxPricePln,
    ...DIET_TYPES.map((tag) => (tags.has(tag) ? 1 : 0)),
  ];
}

export function preferenceFeatureVector(
  profile: OptimizationProfile,
  context: FeatureContext,
  meals: readonly CandidateMeal[] = [],
): number[] {
  const requiredTags = new Set(profile.requiredDietTags ?? []);
  const base = [
    profile.targetCalories / context.mealsPerDay / context.maxCalories,
    (profile.targetProteinG * 4) / profile.targetCalories,
    (profile.targetCarbsG * 4) / profile.targetCalories,
    (profile.targetFatG * 9) / profile.targetCalories,
    Math.min(1, profile.weeklyBudgetPln / 35 / context.maxPricePln),
    ...DIET_TYPES.map((tag) => (requiredTags.has(tag) ? 1 : 0)),
  ];
  const historyIds = new Set(profile.preferredMealIds ?? []);
  const history = meals.filter(({ id }) => historyIds.has(id));
  if (!history.length) return base;
  const centroid = history
    .map((meal) => mealFeatureVector(meal, context))
    .reduce((sum, vector) => sum.map((value, index) => value + vector[index]))
    .map((value) => value / history.length);
  return base.map((value, index) => value * 0.7 + centroid[index] * 0.3);
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length || left.length === 0) {
    throw new RangeError('Cosine vectors must have the same non-zero length');
  }
  const dot = left.reduce((sum, value, index) => sum + value * right[index], 0);
  const leftNorm = Math.sqrt(left.reduce((sum, value) => sum + value ** 2, 0));
  const rightNorm = Math.sqrt(right.reduce((sum, value) => sum + value ** 2, 0));
  return leftNorm && rightNorm ? dot / (leftNorm * rightNorm) : 0;
}

function hashSeed(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed: string) {
  let state = hashSeed(seed) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function shuffled<T>(values: readonly T[], seed: string): T[] {
  const result = [...values];
  const random = seededRandom(seed);
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

function calorieRepresentatives(meals: readonly CandidateMeal[], count: number) {
  const sorted = [...meals].sort(
    (left, right) => left.calories - right.calories || left.id.localeCompare(right.id),
  );
  if (sorted.length <= count) return sorted;
  return Array.from({ length: count }, (_, index) => {
    const position = Math.round((index * (sorted.length - 1)) / Math.max(1, count - 1));
    return sorted[position];
  });
}

const categoryRecord = (value = 0): Record<MealCategory, number> => ({
  BREAKFAST: value,
  SECOND_BREAKFAST: value,
  LUNCH: value,
  SNACK: value,
  DINNER: value,
});

export function selectMealPool(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  options: PoolSelectionOptions,
): PoolSelectionResult {
  const rules = options.rules ?? DEFAULT_OPTIMIZER_RULES;
  const maxPerCategory = options.maxPerCategory ?? 40;
  if (!Number.isInteger(maxPerCategory) || maxPerCategory < 1) {
    throw new RangeError('maxPerCategory must be a positive integer');
  }
  const fullPool = hardFilterMeals(meals, profile);
  const countsByCategory = categoryRecord();
  for (const meal of fullPool) countsByCategory[meal.category] += 1;
  const minimumPerCategory = Math.ceil(rules.days / rules.maximumMealRepeats);
  const insufficientCategories = rules.slots.filter(
    (category) => countsByCategory[category] < minimumPerCategory,
  );
  const context = createFeatureContext(fullPool, rules.slots.length);
  const preference =
    options.preferenceVector ?? preferenceFeatureVector(profile, context, fullPool);
  const scores = Object.fromEntries(
    fullPool.map((meal) => [
      meal.id,
      cosineSimilarity(mealFeatureVector(meal, context), preference),
    ]),
  );

  const selected: CandidateMeal[] = [];
  const favoriteIds = new Set(profile.preferredMealIds);
  for (const category of rules.slots) {
    const categoryMeals = fullPool.filter((meal) => meal.category === category);
    const ranked = [...categoryMeals].sort(
      (left, right) =>
        Number(favoriteIds.has(right.id)) - Number(favoriteIds.has(left.id)) ||
        scores[right.id] - scores[left.id] ||
        left.id.localeCompare(right.id),
    );
    if (options.trim === false || categoryMeals.length <= maxPerCategory) {
      selected.push(...ranked);
      continue;
    }
    const chosen = new Map<string, CandidateMeal>();
    const add = (candidates: readonly CandidateMeal[], count: number) => {
      for (const meal of candidates) {
        if (chosen.size >= maxPerCategory || count <= 0) break;
        if (chosen.has(meal.id)) continue;
        chosen.set(meal.id, meal);
        count -= 1;
      }
    };
    add(ranked, 20);
    add(
      [...categoryMeals].sort(
        (left, right) => left.pricePln - right.pricePln || left.id.localeCompare(right.id),
      ),
      5,
    );
    add(
      [...categoryMeals].sort((left, right) => {
        const leftDensity = left.calories > 0 ? left.proteinG / left.calories : 0;
        const rightDensity = right.calories > 0 ? right.proteinG / right.calories : 0;
        return rightDensity - leftDensity || left.id.localeCompare(right.id);
      }),
      5,
    );
    add(calorieRepresentatives(categoryMeals, 5), 5);
    add(
      shuffled(
        categoryMeals.filter((meal) => !chosen.has(meal.id)),
        `${options.seed}:${category}`,
      ),
      5,
    );
    add(ranked, maxPerCategory - chosen.size);
    selected.push(
      ...[...chosen.values()].sort(
        (left, right) => scores[right.id] - scores[left.id] || left.id.localeCompare(right.id),
      ),
    );
  }

  const selectionId = createHash('sha256')
    .update(
      JSON.stringify({
        seed: options.seed,
        poolVersion: String(options.poolVersion),
        ids: selected.map(({ id }) => id),
      }),
    )
    .digest('hex');
  return {
    status: insufficientCategories.length ? 'INSUFFICIENT_MEALS' : 'READY',
    meals: selected,
    fullPool,
    scores,
    minimumPerCategory,
    countsByCategory,
    insufficientCategories,
    seed: options.seed,
    poolVersion: String(options.poolVersion),
    selectionId,
  };
}

export function assertMealPoolReady(result: PoolSelectionResult): PoolSelectionResult {
  if (result.status !== 'READY') throw new InsufficientMealPoolError(result);
  return result;
}

function preferenceCacheKey(
  userId: string,
  menuVersion: string | number,
  profile: OptimizationProfile,
) {
  const profileHash = createHash('sha256')
    .update(
      JSON.stringify({
        targetCalories: profile.targetCalories,
        targetProteinG: profile.targetProteinG,
        targetCarbsG: profile.targetCarbsG,
        targetFatG: profile.targetFatG,
        weeklyBudgetPln: profile.weeklyBudgetPln,
        excludedAllergens: [...profile.excludedAllergens].sort(),
        requiredDietTags: [...(profile.requiredDietTags ?? [])].sort(),
        dislikedIngredientCodes: [...(profile.dislikedIngredientCodes ?? [])].sort(),
        preferredMealIds: [...(profile.preferredMealIds ?? [])].sort(),
      }),
    )
    .digest('hex')
    .slice(0, 24);
  return `recommendations:preference:${userId}:v${menuVersion}:${profileHash}`;
}

export async function getCachedPreferenceVector({
  cache,
  userId,
  menuVersion,
  profile,
  meals,
  ttlSeconds = 1800,
}: {
  cache: VectorCache;
  userId: string;
  menuVersion: string | number;
  profile: OptimizationProfile;
  meals: readonly CandidateMeal[];
  ttlSeconds?: number;
}): Promise<number[]> {
  const key = preferenceCacheKey(userId, menuVersion, profile);
  const cached = await cache.get(key);
  if (cached) {
    const parsed = JSON.parse(cached) as unknown;
    if (Array.isArray(parsed) && parsed.every((value) => typeof value === 'number')) return parsed;
  }
  const filtered = hardFilterMeals(meals, profile);
  const vector = preferenceFeatureVector(
    profile,
    createFeatureContext(filtered, MEAL_SLOTS.length),
    filtered,
  );
  await cache.set(key, JSON.stringify(vector), 'EX', ttlSeconds);
  return vector;
}
