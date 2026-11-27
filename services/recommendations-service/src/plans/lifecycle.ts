import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { RecommendationsConfig } from '../config/http.ts';
import type {
  CandidateMeal,
  MealPlanCandidate,
  OptimizationProfile,
  OptimizerRules,
} from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { nutrition, menu } from './generate.ts';
import { getOwnedPlan } from './repository.ts';
import { explainStoredPlan } from './explanation.ts';
import { z } from 'zod';
import { eventEnvelopeSchema } from '@nutriplan/contracts';

const stale = () =>
  new AppError('Profil lub oferta zmieniły się. Wygeneruj i zaakceptuj nowy plan.', {
    statusCode: 409,
    code: 'PLAN_STALE',
  });

export async function validateLivePlan(
  _db: PrismaClient,
  config: RecommendationsConfig,
  plan: Awaited<ReturnType<typeof getOwnedPlan>>,
  fetchImpl: typeof fetch = fetch,
) {
  try {
    if (!plan.feasible || !explainStoredPlan(plan).feasible) throw new Error('Invalid snapshot');
  } catch {
    throw new AppError('Plan jest niepełny lub narusza zachowane reguły', {
      statusCode: 422,
      code: 'INVALID_MEAL_PLAN',
    });
  }
  const request = async (base: string, resource: string) => {
    try {
      const response = await fetchImpl(new URL(resource, base), {
        headers: { 'X-Service-Token': config.serviceToken },
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) throw new Error('Dependency unavailable');
      return await response.json();
    } catch {
      throw new ServiceUnavailableError('Nie można potwierdzić aktualnego profilu i oferty');
    }
  };
  const [profileData, catalogData, versionData] = await Promise.all([
    request(config.usersUrl, `/internal/users/${plan.userId}/nutrition-profile`),
    request(config.menuUrl, '/internal/meals?available=true'),
    request(config.menuUrl, '/internal/meals/version'),
  ]);
  const source = nutrition.safeParse(profileData?.data);
  const catalog = menu.safeParse(catalogData);
  if (!source.success || !catalog.success)
    throw new ServiceUnavailableError('Nieprawidłowe dane profilu lub menu');
  const snapshot = plan.inputSnapshot as unknown as {
    profileVersion: number;
    menuVersion: number;
    rules: OptimizerRules;
  };
  const today = new Date();
  const utcToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (plan.weekStart.getTime() < utcToday) throw stale();
  if (
    !plan.feasible ||
    !snapshot.rules ||
    source.data.profileVersion !== snapshot.profileVersion ||
    catalog.data.menuVersion !== snapshot.menuVersion ||
    versionData?.menuVersion !== snapshot.menuVersion
  )
    throw stale();
  const meals: CandidateMeal[] = catalog.data.meals.map((meal) => ({
    ...meal,
    allergenCodes: meal.allergens,
    ingredientCodes: meal.ingredients.map((ingredient) => ingredient.code),
  }));
  const allowed = new Map(meals.map((meal) => [meal.id, meal]));
  const selected: MealPlanCandidate = {
    days: plan.days.map((day) => ({
      day: day.dayOfWeek,
      items: day.items.map((item) => {
        const current = allowed.get(item.mealId);
        if (
          !current ||
          !current.isAvailable ||
          current.version !== item.mealVersion ||
          current.pricePln !== item.pricePln ||
          current.calories !== item.calories ||
          current.proteinG !== Number(item.proteinG) ||
          current.carbsG !== Number(item.carbsG) ||
          current.fatG !== Number(item.fatG) ||
          JSON.stringify([...current.allergenCodes].sort()) !==
            JSON.stringify([...item.allergenCodes].sort())
        )
          throw stale();
        return {
          slot: item.slot,
          meal: current,
        };
      }),
    })),
  };
  const restrictions = (type: string) =>
    source.data.restrictions
      .filter((restriction) => restriction.type === type)
      .map((restriction) => restriction.value);
  const profile: OptimizationProfile = {
    targetCalories: source.data.targetCalories,
    targetProteinG: source.data.targetProteinG,
    targetCarbsG: source.data.targetCarbsG,
    targetFatG: source.data.targetFatG,
    weeklyBudgetPln: source.data.weeklyBudgetPln,
    excludedAllergens: restrictions('ALLERGEN'),
    requiredDietTags: restrictions('DIET_TYPE'),
    dislikedIngredientCodes: restrictions('DISLIKED_INGREDIENT'),
    preferredMealIds: source.data.preferredMealIds,
  };
  if (
    selected.days.some((day) =>
      day.items.some(
        ({ meal }) =>
          !(profile.requiredDietTags ?? []).every((tag) => meal.dietTags?.includes(tag)) ||
          meal.ingredientCodes?.some((code) => profile.dislikedIngredientCodes?.includes(code)),
      ),
    )
  )
    throw stale();
  const evaluation = evaluatePlan(selected, profile, snapshot.rules);
  if (!evaluation.feasible) throw stale();
  return {
    plan,
    profileVersion: source.data.profileVersion,
    menuVersion: catalog.data.menuVersion,
    evaluation,
    profile,
    rules: snapshot.rules,
    selected,
    meals,
  };
}

export async function acceptPlan(
  db: PrismaClient,
  config: RecommendationsConfig,
  id: string,
  userId: string,
  fetchImpl?: typeof fetch,
) {
  const plan = await getOwnedPlan(db, id, userId);
  if (plan.status !== 'DRAFT') throw new ConflictError('Only DRAFT can become ACCEPTED');
  await validateLivePlan(db, config, plan, fetchImpl);
  const saved = await db.mealPlan.updateMany({
    where: { id, userId, status: 'DRAFT', editRevision: plan.editRevision },
    data: { status: 'ACCEPTED', acceptedAt: new Date() },
  });
  if (!saved.count) throw new ConflictError('Plan state changed during acceptance');
  return getOwnedPlan(db, id, userId);
}

export async function validateOrderPlan(
  db: PrismaClient,
  config: RecommendationsConfig,
  id: string,
  userId: string,
  fetchImpl?: typeof fetch,
  renewalId?: string,
) {
  const plan = await getOwnedPlan(db, id, userId);
  if (plan.status !== 'ACCEPTED') throw new ConflictError('Order requires an ACCEPTED plan');
  const renewal = await db.renewalPlan.findUnique({ where: { planId: id }, select: { key: true } });
  if (renewal?.key !== renewalId) throw new ConflictError('Meal plan does not match the renewal');
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (plan.weekStart.getTime() < today) throw new ValidationError('Plan starts in the past');
  const verified = await validateLivePlan(db, config, plan, fetchImpl);
  // Recheck state after network I/O, in case the order projection/archiver raced validation.
  const latest = await db.mealPlan.findUnique({ where: { id }, select: { status: true } });
  if (latest?.status !== 'ACCEPTED')
    throw new ConflictError('Plan state changed during validation');
  const { profileVersion, menuVersion, evaluation } = verified;
  return { plan, profileVersion, menuVersion, evaluation, verifiedAt: new Date().toISOString() };
}

export async function currentPlan(db: PrismaClient, userId: string, now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const plan = await db.mealPlan.findFirst({
    where: {
      userId,
      status: { in: ['ACCEPTED', 'ORDERED'] },
      weekStart: { lte: today, gte: new Date(today.getTime() - 6 * 86400000) },
    },
    orderBy: [{ acceptedAt: 'desc' }, { createdAt: 'desc' }],
    include: { days: { orderBy: { dayOfWeek: 'asc' }, include: { items: true } } },
  });
  if (!plan) throw new NotFoundError('No active meal plan for this week');
  return plan;
}

export async function archiveOldPlans(db: PrismaClient, now = new Date()) {
  return db.mealPlan.updateMany({
    where: {
      weekStart: { lt: new Date(now.getTime() - 56 * 86400000) },
      status: { not: 'ARCHIVED' },
    },
    data: { status: 'ARCHIVED' },
  });
}

export async function applyOrderCreated(db: PrismaClient, raw: unknown) {
  const event = eventEnvelopeSchema.parse(raw);
  if (event.type !== 'order.created') throw new Error('Expected order.created');
  const payload = z
    .object({
      mealPlanId: z.string().uuid(),
      userId: z.string().uuid(),
      orderId: z.string().uuid(),
    })
    .parse(event.payload);
  try {
    await db.$transaction(async (tx) => {
      if (await tx.processedEvent.findUnique({ where: { eventId: event.eventId } })) return;
      const plan = await tx.mealPlan.findUnique({ where: { id: payload.mealPlanId } });
      if (!plan) throw new NotFoundError('Order references unknown meal plan');
      if (plan.userId !== payload.userId) throw new ForbiddenError();
      if (
        !['ACCEPTED', 'ORDERED', 'ARCHIVED'].includes(plan.status) ||
        (plan.status === 'ARCHIVED' && !plan.acceptedAt)
      )
        throw new ConflictError('Order references unaccepted plan');
      await tx.mealPlan.updateMany({
        where: { id: plan.id, status: 'ACCEPTED' },
        data: { status: 'ORDERED' },
      });
      await tx.processedEvent.create({ data: { eventId: event.eventId } });
    });
  } catch (error) {
    if (!(await db.processedEvent.findUnique({ where: { eventId: event.eventId } }))) throw error;
  }
}
