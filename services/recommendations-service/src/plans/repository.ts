import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@nutriplan/common';
import {
  MEAL_SLOTS,
  type MealPlanCandidate,
  type OptimizationProfile,
  type OptimizerRules,
} from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import type { OptimizationAttempt } from '../optimizers/strategy.ts';
import type { FixedAssignment } from '../optimizers/types.ts';
import { respectsFixedAssignments } from '../optimizers/fixed-assignments.ts';
import type { PlanAlgorithm, Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { randomUUID } from 'node:crypto';
import type { GENERATION_POLICY } from '../config/generation-policy.ts';

const DAY_MS = 86_400_000;
export const planDetail = {
  days: { orderBy: { dayOfWeek: 'asc' as const }, include: { items: true } },
};

export interface SavePlanInput {
  fixedAssignments?: readonly FixedAssignment[];
  renewal?: { key: string; maxTotalPln: number };
  optimizationAttempts?: OptimizationAttempt[];
  generationPolicy?: typeof GENERATION_POLICY;
  rejectedMeals?: Array<{ mealId: string; mealName: string; reasons: string[] }>;
  deadlineAtMs?: number;
  correlationId?: string;
  userId: string;
  weekStart: string;
  candidate: MealPlanCandidate;
  profile: OptimizationProfile;
  profileVersion: number;
  menuVersion: number;
  configurationId: string;
  poolSeed: string;
  algorithm: PlanAlgorithm;
  solveTimeMs: number;
  rules: OptimizerRules;
}

export function planStartDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ValidationError('weekStart must be YYYY-MM-DD');
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new ValidationError('weekStart is not a valid calendar date');
  return date;
}

/** The plan and its event are committed atomically; every meal is a local snapshot. */
export async function saveGeneratedPlan(db: PrismaClient, input: SavePlanInput) {
  // Take ownership of the input before the first await so callers cannot change the snapshot mid-save.
  const data = structuredClone(input);
  const checkDeadline = () => {
    if (data.deadlineAtMs !== undefined && Date.now() >= data.deadlineAtMs)
      throw new AppError('Generation deadline exceeded', {
        statusCode: 504,
        code: 'OPTIMIZER_TIMEOUT',
      });
  };
  checkDeadline();
  const date = planStartDate(data.weekStart);
  const fixed = data.fixedAssignments ?? [];
  if (!respectsFixedAssignments(data.candidate, fixed))
    throw new AppError('Plan nie zachował wybranych dań', {
      statusCode: 422,
      code: 'INVALID_MEAL_PLAN',
    });
  const locked = new Set(fixed.map(({ day, slot }) => `${day}:${slot}`));
  if (data.rules.days !== 7 || JSON.stringify(data.rules.slots) !== JSON.stringify(MEAL_SLOTS))
    throw new ValidationError('Orderable plans require seven days and five canonical slots');
  if (
    !Number.isSafeInteger(data.profileVersion) ||
    data.profileVersion < 1 ||
    !Number.isSafeInteger(data.menuVersion) ||
    data.menuVersion < 1
  )
    throw new ValidationError('Positive profile/menu versions are required');
  if (
    !data.userId ||
    !data.configurationId ||
    !data.poolSeed ||
    !Number.isFinite(data.solveTimeMs) ||
    data.solveTimeMs < 0
  )
    throw new ValidationError('Plan provenance and valid solveTimeMs are required');
  for (const day of data.candidate.days) {
    for (const { meal } of day.items) {
      if (
        !Number.isSafeInteger(meal.version) ||
        meal.version! < 1 ||
        !Number.isSafeInteger(meal.pricePln) ||
        meal.pricePln < 0 ||
        !Number.isSafeInteger(meal.calories) ||
        meal.calories < 0 ||
        [meal.proteinG, meal.carbsG, meal.fatG].some((n) => !Number.isFinite(n) || n < 0)
      )
        throw new ValidationError(
          'Meals require a version and finite non-negative nutrition/price values',
        );
      if (
        meal.isAvailable === false ||
        !(data.profile.requiredDietTags ?? []).every((tag) => meal.dietTags?.includes(tag)) ||
        meal.ingredientCodes?.some((code) => data.profile.dislikedIngredientCodes?.includes(code))
      )
        throw new ValidationError('Meal violates availability, diet or ingredient preferences');
    }
  }
  const evaluation = evaluatePlan(data.candidate, data.profile, data.rules);
  if (!evaluation.feasible)
    throw new AppError('Plan violates hard constraints', {
      statusCode: 422,
      code: 'INVALID_MEAL_PLAN',
      details: evaluation.constraintViolations,
    });
  if (data.renewal && evaluation.totalCost > data.renewal.maxTotalPln)
    throw new AppError('Koszt przekracza limit odnowienia', {
      statusCode: 422,
      code: 'RENEWAL_PRICE_LIMIT',
    });
  return db.$transaction(
    async (tx) => {
      checkDeadline();
      const plan = await tx.mealPlan.create({
        data: {
          userId: data.userId,
          weekStart: date,
          ...(data.renewal
            ? {
                renewal: { create: data.renewal },
                status: 'ACCEPTED',
                acceptedAt: new Date(),
              }
            : {}),
          algorithm: data.algorithm,
          targetCalories: data.profile.targetCalories,
          actualCalories: Math.round(
            evaluation.dailyTotals.reduce((sum, day) => sum + day.calories, 0) / 7,
          ),
          totalCostPln: evaluation.totalCost,
          feasible: true,
          inputSnapshot: {
            profile: data.profile,
            rules: data.rules,
            profileVersion: data.profileVersion,
            menuVersion: data.menuVersion,
            configurationId: data.configurationId,
            poolSeed: data.poolSeed,
            ...(data.generationPolicy ? { generationPolicy: data.generationPolicy } : {}),
            ...(data.optimizationAttempts
              ? { optimizationAttempts: data.optimizationAttempts }
              : {}),
            rejectedMeals: data.rejectedMeals ?? null,
          } as unknown as Prisma.InputJsonValue,
          calorieDeviationPct: evaluation.calorieMape,
          macroDeviationPct: evaluation.macroMape,
          diversityScore: evaluation.diversityScore,
          objectiveValue: evaluation.objectiveValue,
          solveTimeMs: Math.ceil(data.solveTimeMs),
          days: {
            create: data.candidate.days.map((day) => {
              const totals = evaluation.dailyTotals.find((totals) => totals.day === day.day)!;
              return {
                dayOfWeek: day.day,
                date: new Date(date.getTime() + (day.day - 1) * DAY_MS),
                calories: totals.calories,
                proteinG: totals.proteinG,
                carbsG: totals.carbsG,
                fatG: totals.fatG,
                items: {
                  create: day.items.map(({ slot, meal }) => ({
                    slot,
                    isLocked: locked.has(`${day.day}:${slot}`),
                    mealId: meal.id,
                    mealName: meal.name,
                    calories: meal.calories,
                    proteinG: meal.proteinG,
                    carbsG: meal.carbsG,
                    fatG: meal.fatG,
                    pricePln: meal.pricePln,
                    allergenCodes: meal.allergenCodes,
                    dietTags: meal.dietTags ?? [],
                    ingredientCodes: meal.ingredientCodes ?? [],
                    mealVersion: meal.version!,
                  })),
                },
              };
            }),
          },
        },
        include: planDetail,
      });
      const eventId = randomUUID();
      await tx.outboxEvent.create({
        data: {
          id: eventId,
          type: 'mealplan.generated',
          aggregateId: plan.id,
          sequence: 1,
          payload: {
            eventId,
            type: 'mealplan.generated',
            version: 1,
            occurredAt: new Date().toISOString(),
            correlationId: data.correlationId ?? randomUUID(),
            producer: 'recommendations-service',
            payload: {
              mealPlanId: plan.id,
              userId: plan.userId,
              algorithm: plan.algorithm,
              weekStart: data.weekStart,
              totalCostPln: plan.totalCostPln,
            },
          },
        },
      });
      checkDeadline();
      return plan;
    },
    { timeout: Math.max(1, Math.min(5000, (data.deadlineAtMs ?? Date.now() + 5000) - Date.now())) },
  );
}

export async function getOwnedPlan(db: PrismaClient, id: string, userId: string) {
  const plan = await db.mealPlan.findUnique({ where: { id }, include: planDetail });
  if (!plan) throw new NotFoundError('Meal plan not found');
  if (plan.userId !== userId) throw new ForbiddenError('Meal plan belongs to another user');
  return plan;
}

export async function deleteDraftPlan(db: PrismaClient, id: string, userId: string) {
  await getOwnedPlan(db, id, userId);
  const deleted = await db.mealPlan.deleteMany({ where: { id, userId, status: 'DRAFT' } });
  if (!deleted.count) throw new ConflictError('Only DRAFT plans may be deleted');
}

export async function listOwnedPlans(db: PrismaClient, userId: string, page = 1, limit = 20) {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new ValidationError('Invalid pagination');
  const where = { userId };
  const [items, total] = await db.$transaction([
    db.mealPlan.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    db.mealPlan.count({ where }),
  ]);
  return { items, total, page, limit };
}
