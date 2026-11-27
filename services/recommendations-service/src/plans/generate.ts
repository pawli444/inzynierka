import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
} from '@nutriplan/common';
import { ALLERGENS, DIET_TYPES } from '@nutriplan/contracts';
import { MEAL_SLOTS, type OptimizationProfile } from '../domain/types.ts';
import type { RecommendationsConfig } from '../config/http.ts';
import { OPTIMIZER_DEFAULTS } from '../config/optimizer-defaults.ts';
import { GENERATION_POLICY } from '../config/generation-policy.ts';
import { GenerationQueue } from './generation-queue.ts';
import { loadOptimizerRules } from '../evaluation/config.ts';
import { assertMealPoolReady } from '../filtering/content-based.ts';
import { cachedMealPool, type PoolCache } from './pool-cache.ts';
import {
  optimizeWithCascade,
  type OptimizationAttempt,
  type OptimizerStrategy,
} from '../optimizers/strategy.ts';
import { planStartDate, saveGeneratedPlan } from './repository.ts';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { diagnoseMealPool } from './diagnostics.ts';

export const generationQueue = new GenerationQueue(
  GENERATION_POLICY.concurrency,
  GENERATION_POLICY.maxQueued,
);

export const nutrition = z.object({
  targetCalories: z.number().int().positive(),
  targetProteinG: z.number().int().positive(),
  targetCarbsG: z.number().int().positive(),
  targetFatG: z.number().int().positive(),
  weeklyBudgetPln: z.number().int().positive(),
  profileVersion: z.number().int().positive(),
  mealsPerDay: z.literal(5),
  preferredMealIds: z.array(z.uuid()).optional(),
  restrictions: z.array(
    z.object({
      type: z.enum(['ALLERGEN', 'DIET_TYPE', 'DISLIKED_INGREDIENT']),
      value: z.string(),
    }),
  ),
});
export const menu = z.object({
  menuVersion: z.number().int().positive(),
  meals: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string().min(1),
      category: z.enum(MEAL_SLOTS),
      pricePln: z.number().int().positive(),
      calories: z.number().int().positive(),
      proteinG: z.number().finite().nonnegative(),
      carbsG: z.number().finite().nonnegative(),
      fatG: z.number().finite().nonnegative(),
      allergens: z.array(z.enum(ALLERGENS)),
      dietTags: z.array(z.enum(DIET_TYPES)),
      ingredients: z.array(z.object({ code: z.string() })),
      version: z.number().int().positive(),
      isAvailable: z.boolean(),
    }),
  ),
});

export interface GenerateDependencies {
  cache?: PoolCache;
  observeSolver?: (attempt: OptimizationAttempt, wallTimeMs: number) => void;
  cacheMetric?: (event: 'hit' | 'miss' | 'error') => void;
  db: PrismaClient;
  config: Pick<RecommendationsConfig, 'serviceToken' | 'usersUrl' | 'menuUrl'>;
  fetchImpl?: typeof fetch;
  optimize?: typeof optimizeWithCascade;
}

export async function generatePlan(
  {
    db,
    config,
    fetchImpl = fetch,
    optimize = optimizeWithCascade,
    cache,
    cacheMetric,
    observeSolver,
  }: GenerateDependencies,
  input: {
    userId: string;
    role: 'ADMIN' | 'CLIENT' | 'COURIER';
    weekStart: string;
    strategy?: OptimizerStrategy;
    correlationId?: string;
    renewal?: { key: string; maxTotalPln: number };
  },
) {
  planStartDate(input.weekStart);
  if (input.strategy && input.role !== 'ADMIN')
    throw new ForbiddenError('Only ADMIN can override the optimizer strategy');
  const deadline = Date.now() + GENERATION_POLICY.deadlineMs;
  const checkDeadline = () => {
    if (Date.now() >= deadline)
      throw new AppError('Generation deadline exceeded', {
        statusCode: 504,
        code: 'OPTIMIZER_TIMEOUT',
      });
  };
  const request = async (base: string, route: string, label: string) => {
    checkDeadline();
    try {
      const response = await fetchImpl(new URL(route, base), {
        headers: {
          'X-Service-Token': config.serviceToken,
          'X-Correlation-Id': input.correlationId ?? '',
        },
        signal: AbortSignal.timeout(Math.max(1, Math.min(1500, deadline - Date.now()))),
      });
      if (label === 'users-service' && response.status === 404)
        throw new AppError('Uzupełnij profil żywieniowy', {
          statusCode: 422,
          code: 'NUTRITION_PROFILE_REQUIRED',
        });
      if (!response.ok) throw new ServiceUnavailableError(`${label} jest niedostępny`);
      return await response.json();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new ServiceUnavailableError(`${label} jest niedostępny`);
    }
  };
  const [rawProfile, rawMenu, rawVersion] = await Promise.all([
    request(config.usersUrl, `/internal/users/${input.userId}/nutrition-profile`, 'users-service'),
    request(config.menuUrl, '/internal/meals?available=true', 'menu-service'),
    request(config.menuUrl, '/internal/meals/version', 'menu-service'),
  ]);
  const profileResponse = z.object({ data: nutrition }).safeParse(rawProfile);
  if (!profileResponse.success)
    throw new ServiceUnavailableError('users-service zwrócił nieprawidłowy profil');
  const catalog = menu.safeParse(rawMenu);
  if (!catalog.success)
    throw new ServiceUnavailableError('menu-service zwrócił nieprawidłowe menu');
  if (rawVersion.menuVersion !== catalog.data.menuVersion)
    throw new ConflictError('Menu zmieniło się podczas generowania; spróbuj ponownie');
  const source = profileResponse.data.data;
  const restrictions = (type: string) =>
    source.restrictions.filter((r) => r.type === type).map((r) => r.value);
  const profile: OptimizationProfile = {
    targetCalories: source.targetCalories,
    targetProteinG: source.targetProteinG,
    targetCarbsG: source.targetCarbsG,
    targetFatG: source.targetFatG,
    weeklyBudgetPln: Math.min(source.weeklyBudgetPln, input.renewal?.maxTotalPln ?? Infinity),
    excludedAllergens: restrictions('ALLERGEN'),
    requiredDietTags: restrictions('DIET_TYPE'),
    dislikedIngredientCodes: restrictions('DISLIKED_INGREDIENT'),
    ...(source.preferredMealIds?.length && { preferredMealIds: source.preferredMealIds }),
  };
  const rules = loadOptimizerRules();
  const poolSeed = createHash('sha256')
    .update(JSON.stringify([input.userId, source.profileVersion, catalog.data.menuVersion, rules]))
    .digest('hex');
  const meals = catalog.data.meals.map((meal) => ({
    ...meal,
    allergenCodes: meal.allergens,
    ingredientCodes: meal.ingredients.map((ingredient) => ingredient.code),
  }));
  diagnoseMealPool(meals, profile, rules);
  const pool = assertMealPoolReady(
    await cachedMealPool(
      {
        userId: input.userId,
        profileVersion: source.profileVersion,
        menuVersion: catalog.data.menuVersion,
        profile,
        rules,
        meals,
        seed: poolSeed,
      },
      cache,
      cacheMetric,
    ),
  );
  checkDeadline();
  const queueBudget = deadline - Date.now() - GENERATION_POLICY.persistenceReserveMs;
  if (queueBudget <= 0)
    throw new AppError('Generation deadline exceeded', {
      statusCode: 504,
      code: 'OPTIMIZER_TIMEOUT',
    });
  const outcome = await generationQueue.run(
    async () => {
      // Queuing consumes the original HTTP deadline. Never grant a fresh budget after waiting.
      checkDeadline();
      const remaining = deadline - Date.now() - GENERATION_POLICY.persistenceReserveMs;
      if (remaining <= 0)
        throw new AppError('Generation deadline exceeded', {
          statusCode: 504,
          code: 'OPTIMIZER_TIMEOUT',
        });
      return optimize(
        profile,
        pool,
        {
          rules,
          requestedStrategy: input.strategy,
          role: input.role,
          seed: `${poolSeed}:${input.weekStart}`,
          totalTimeLimitMs: remaining,
          tryDayMenuMilp: true,
          milpAttemptLimitMs: GENERATION_POLICY.milpAttemptMs,
        },
        { observeAttempt: observeSolver },
      );
    },
    Math.min(GENERATION_POLICY.maxQueueWaitMs, queueBudget),
  );
  checkDeadline();
  const [latestMenu, latestProfile] = await Promise.all([
    request(config.menuUrl, '/internal/meals/version', 'menu-service'),
    request(config.usersUrl, `/internal/users/${input.userId}/nutrition-profile`, 'users-service'),
  ]);
  if (
    latestMenu.menuVersion !== catalog.data.menuVersion ||
    latestProfile.data?.profileVersion !== source.profileVersion
  )
    throw new AppError('Profil lub menu zmieniły się; wygeneruj nowy plan', {
      statusCode: 409,
      code: 'PLAN_STALE',
    });
  checkDeadline();
  if (!outcome.result.plan || !outcome.result.feasible)
    throw new AppError('No feasible plan', { statusCode: 504, code: 'OPTIMIZER_TIMEOUT' });
  try {
    return await saveGeneratedPlan(db, {
      userId: input.userId,
      weekStart: input.weekStart,
      renewal: input.renewal,
      candidate: outcome.result.plan,
      profile,
      rules,
      profileVersion: source.profileVersion,
      menuVersion: catalog.data.menuVersion,
      configurationId: OPTIMIZER_DEFAULTS.configurationId,
      poolSeed,
      generationPolicy: GENERATION_POLICY,
      optimizationAttempts: outcome.attempts,
      algorithm: outcome.result.algorithm,
      solveTimeMs: outcome.result.solveTimeMs,
      deadlineAtMs: deadline,
      correlationId: input.correlationId,
      rejectedMeals: meals.flatMap((meal) => {
        const reasons: string[] = [];
        if (!meal.isAvailable) reasons.push('UNAVAILABLE');
        if (meal.allergenCodes.some((code) => profile.excludedAllergens.includes(code)))
          reasons.push('ALLERGEN');
        if (
          !(profile.requiredDietTags ?? []).every((tag) =>
            meal.dietTags.includes(tag as (typeof meal.dietTags)[number]),
          )
        )
          reasons.push('DIET');
        if (meal.ingredientCodes.some((code) => profile.dislikedIngredientCodes?.includes(code)))
          reasons.push('DISLIKED_INGREDIENT');
        if (!reasons.length && !pool.meals.some((candidate) => candidate.id === meal.id))
          reasons.push('POOL_LIMIT');
        return reasons.length ? [{ mealId: meal.id, mealName: meal.name, reasons }] : [];
      }),
    });
  } catch (error) {
    checkDeadline();
    throw error;
  }
}
