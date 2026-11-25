import {
  AppError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '@nutriplan/common';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { RecommendationsConfig } from '../config/http.ts';
import type { CandidateMeal, MealPlanCandidate, PlanEvaluation } from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { selectMealPool } from '../filtering/content-based.ts';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { GeneticOptimizer } from '../optimizers/genetic.ts';
import { MilpOptimizer } from '../optimizers/milp.ts';
import type { FixedAssignment } from '../optimizers/types.ts';
import { generationQueue } from './generate.ts';
import { validateLivePlan } from './lifecycle.ts';
import { getOwnedPlan, planDetail } from './repository.ts';

type Dependencies = { db: PrismaClient; config: RecommendationsConfig; fetchImpl?: typeof fetch };
type PlanIdentity = { id: string; userId: string; expectedRevision?: number };
type Snapshot = { itemId: string; mealId: string; isLocked: boolean };
const snapshotSchema = z
  .array(z.object({ itemId: z.uuid(), mealId: z.uuid(), isLocked: z.boolean() }))
  .length(35);
const changed = () => new ConflictError('Szkic się zmienił. Odśwież go i ponów operację.');
const unavailable = () =>
  new AppError('Brak dopuszczalnego jadłospisu z tym wyborem.', {
    statusCode: 422,
    code: 'NO_FEASIBLE_PLAN',
  });

async function draft(
  { db, config, fetchImpl }: Dependencies,
  { id, userId, expectedRevision }: PlanIdentity,
) {
  const plan = await getOwnedPlan(db, id, userId);
  if (plan.status !== 'DRAFT')
    throw new ConflictError('Edytować można wyłącznie szkic jadłospisu.');
  if (expectedRevision !== undefined && expectedRevision !== plan.editRevision) throw changed();
  const live = await validateLivePlan(db, config, plan, fetchImpl);
  const pool = selectMealPool(live.meals, live.profile, {
    rules: live.rules,
    seed: id,
    poolVersion: live.menuVersion,
    trim: false,
  });
  return { ...live, plan, pool };
}

type Draft = Awaited<ReturnType<typeof draft>>;
function positions({ plan }: Draft) {
  return plan.days.flatMap((day) => day.items.map((item) => ({ day: day.dayOfWeek, item })));
}

function metricView(evaluation: PlanEvaluation) {
  return {
    totalCostPln: evaluation.totalCost,
    objectiveValue: evaluation.objectiveValue,
    days: evaluation.dailyTotals,
  };
}

function replaceItems(current: Draft, snapshot: Snapshot[]): MealPlanCandidate {
  const choices = new Map(snapshot.map((item) => [item.itemId, item]));
  const catalogue = new Map(current.pool.meals.map((meal) => [meal.id, meal]));
  return {
    days: current.plan.days.map((day) => ({
      day: day.dayOfWeek,
      items: day.items.map((item) => {
        const meal = catalogue.get(choices.get(item.id)?.mealId ?? '');
        if (!meal || meal.category !== item.slot) throw unavailable();
        return { slot: item.slot, meal };
      }),
    })),
  };
}

async function verifyVersions({ config, fetchImpl = fetch }: Dependencies, current: Draft) {
  const request = async (base: string, resource: string) => {
    try {
      const response = await fetchImpl(new URL(resource, base), {
        headers: { 'X-Service-Token': config.serviceToken },
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) throw new Error('Dependency unavailable');
      return await response.json();
    } catch {
      throw new ServiceUnavailableError('Nie można potwierdzić aktualnego profilu i oferty.');
    }
  };
  const [catalogue, profile] = await Promise.all([
    request(config.menuUrl, '/internal/meals/version'),
    request(config.usersUrl, `/internal/users/${current.plan.userId}/nutrition-profile`),
  ]);
  if (
    catalogue?.menuVersion !== current.menuVersion ||
    profile?.data?.profileVersion !== current.profileVersion
  )
    throw changed();
}

async function finish(
  deps: Dependencies,
  current: Draft,
  candidate: MealPlanCandidate,
  locks: ReadonlySet<string>,
  mode: 'preview' | 'save' | 'undo',
  expectedPreview?: string,
) {
  const { db } = deps;
  const { plan } = current;
  const evaluation = evaluatePlan(candidate, current.profile, current.rules);
  if (!evaluation.feasible) throw unavailable();
  const comparison = { before: metricView(current.evaluation), after: metricView(evaluation) };
  const candidatePositions = new Map(
    candidate.days.map((day) => [
      day.day,
      new Map(day.items.map(({ slot, meal }) => [slot, meal])),
    ]),
  );
  const updates = plan.days.flatMap((day) =>
    day.items.map((item) => ({
      item,
      day: day.dayOfWeek,
      meal: candidatePositions.get(day.dayOfWeek)!.get(item.slot)!,
      isLocked: locks.has(item.id),
    })),
  );
  const changes = updates
    .filter(({ item, meal }) => item.mealId !== meal.id)
    .map(({ day, item, meal }) => ({ day, slot: item.slot, from: item.mealName, to: meal.name }));
  if (mode === 'preview' || expectedPreview !== undefined) {
    const previewFingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          plan.id,
          plan.editRevision,
          current.menuVersion,
          updates.map(({ item, meal, isLocked }) => [item.id, meal.id, isLocked]).sort(),
        ]),
      )
      .digest('hex');
    if (mode === 'preview')
      return { plan: null, comparison, changes, canUndo: false, previewFingerprint };
    if (expectedPreview !== previewFingerprint)
      throw new AppError('Wynik podmiany zmienił się. Wyświetl nowy podgląd.', {
        statusCode: 409,
        code: 'PLAN_PREVIEW_CHANGED',
      });
  }
  await verifyVersions(deps, current);
  if (
    mode === 'save' &&
    !updates.some(
      ({ item, meal, isLocked }) => item.mealId !== meal.id || item.isLocked !== isLocked,
    )
  ) {
    const latest = await db.mealPlan.findFirst({
      where: { id: plan.id, editRevision: plan.editRevision, status: 'DRAFT' },
      include: { ...planDetail, undo: { select: { planId: true } } },
    });
    if (!latest) throw changed();
    const { undo, ...same } = latest;
    return { plan: same, comparison, changes, canUndo: Boolean(undo) };
  }
  return db.$transaction(async (tx) => {
    const updated = await tx.mealPlan.updateMany({
      where: { id: plan.id, userId: plan.userId, status: 'DRAFT', editRevision: plan.editRevision },
      data: {
        editRevision: { increment: 1 },
        totalCostPln: evaluation.totalCost,
        actualCalories: Math.round(
          evaluation.dailyTotals.reduce((sum, day) => sum + day.calories, 0) / current.rules.days,
        ),
        calorieDeviationPct: evaluation.calorieMape,
        macroDeviationPct: evaluation.macroMape,
        diversityScore: evaluation.diversityScore,
        objectiveValue: evaluation.objectiveValue,
      },
    });
    if (!updated.count) throw changed();
    if (mode === 'undo') await tx.mealPlanUndo.delete({ where: { planId: plan.id } });
    else {
      const items = updates.map(({ item }) => ({
        itemId: item.id,
        mealId: item.mealId,
        isLocked: item.isLocked,
      }));
      await tx.mealPlanUndo.upsert({
        where: { planId: plan.id },
        create: { planId: plan.id, items },
        update: { items },
      });
    }
    for (const { item, meal, isLocked } of updates) {
      if (item.mealId === meal.id && item.isLocked === isLocked) continue;
      await tx.mealPlanItem.update({
        where: { id: item.id },
        data: {
          mealId: meal.id,
          mealName: meal.name,
          isLocked,
          mealVersion: meal.version!,
          calories: meal.calories,
          proteinG: meal.proteinG,
          carbsG: meal.carbsG,
          fatG: meal.fatG,
          pricePln: meal.pricePln,
          allergenCodes: meal.allergenCodes,
          dietTags: meal.dietTags ?? [],
          ingredientCodes: meal.ingredientCodes ?? [],
        },
      });
    }
    for (const day of plan.days) {
      const totals = evaluation.dailyTotals.find((entry) => entry.day === day.dayOfWeek)!;
      if (changes.some((change) => change.day === day.dayOfWeek))
        await tx.mealPlanDay.update({
          where: { id: day.id },
          data: {
            calories: totals.calories,
            proteinG: totals.proteinG,
            carbsG: totals.carbsG,
            fatG: totals.fatG,
          },
        });
    }
    return {
      plan: await tx.mealPlan.findUniqueOrThrow({ where: { id: plan.id }, include: planDetail }),
      comparison,
      changes,
      canUndo: mode === 'save',
    };
  });
}

export async function editDraftPlan(
  deps: Dependencies,
  input: PlanIdentity & {
    day?: number;
    lockedItemIds?: string[];
    replacement?: { itemId: string; mealId: string };
    preview?: boolean;
    expectedPreview?: string;
  },
) {
  const current = await draft(deps, input);
  const items = positions(current);
  const locks = new Set(
    input.lockedItemIds ?? items.filter(({ item }) => item.isLocked).map(({ item }) => item.id),
  );
  if ([...locks].some((id) => !items.some(({ item }) => item.id === id)))
    throw new ValidationError('Blokady muszą wskazywać pozycje tego szkicu.');
  const replacement = input.replacement;
  let day = input.day;
  if (replacement) {
    const target = items.find(({ item }) => item.id === replacement.itemId);
    if (!target) throw new NotFoundError('Nie znaleziono pozycji w tym jadłospisie.');
    if (locks.has(target.item.id)) throw new ConflictError('Najpierw odblokuj posiłek.');
    if (
      replacement.mealId === target.item.mealId ||
      !current.pool.meals.some(
        (meal) => meal.id === replacement.mealId && meal.category === target.item.slot,
      )
    )
      throw new ValidationError('Wybierz inny dostępny posiłek z tej kategorii.');
    day = target.day;
  }
  const fixed: FixedAssignment[] = items.flatMap(({ item, day: itemDay }) => {
    const entry = { day: itemDay, slot: item.slot, mealId: item.mealId };
    if (replacement?.itemId === item.id) return [{ ...entry, mealId: replacement.mealId }];
    return locks.has(item.id) || (day !== undefined && day !== itemDay) ? [entry] : [];
  });

  let candidate = replacement
    ? replaceItems(
        current,
        items.map(({ item }) => ({
          itemId: item.id,
          mealId: item.id === replacement.itemId ? replacement.mealId : item.mealId,
          isLocked: locks.has(item.id),
        })),
      )
    : current.selected;
  if (fixed.length < items.length) {
    const selected = selectMealPool(current.pool.meals, current.profile, {
      rules: current.rules,
      seed: current.plan.id,
      poolVersion: current.menuVersion,
    });
    const required = new Set(
      current.selected.days.flatMap(({ items }) => items.map(({ meal }) => meal.id)),
    );
    if (replacement) required.add(replacement.mealId);
    const candidates = new Map(selected.meals.map((meal) => [meal.id, meal]));
    for (const meal of current.pool.meals) if (required.has(meal.id)) candidates.set(meal.id, meal);
    const optimizer = day !== undefined ? new MilpOptimizer() : new GeneticOptimizer();
    const result = await generationQueue.run(
      () =>
        optimizer.solve(current.profile, [...candidates.values()], {
          rules: current.rules,
          fixedAssignments: fixed,
          seed: current.plan.id,
          timeLimitMs: day !== undefined ? 360 : 1300,
          hardTimeoutMs: day !== undefined ? 670 : 2200,
        }),
      day !== undefined ? 100 : 500,
    );
    if (
      result.plan &&
      (replacement || result.evaluation!.objectiveValue <= current.evaluation.objectiveValue)
    ) {
      candidate = result.plan;
    }
  }
  const assigned = new Map(
    candidate.days.flatMap(({ day, items }) =>
      items.map(({ slot, meal }) => [`${day}:${slot}`, meal.id] as const),
    ),
  );
  if (fixed.some(({ day, slot, mealId }) => assigned.get(`${day}:${slot}`) !== mealId))
    throw unavailable();
  return finish(
    deps,
    current,
    candidate,
    locks,
    input.preview ? 'preview' : 'save',
    input.expectedPreview,
  );
}

export async function mealAlternatives(
  deps: Dependencies,
  input: PlanIdentity & { itemId: string },
) {
  const current = await draft(deps, input);
  const target = positions(current).find(({ item }) => item.id === input.itemId);
  if (!target) throw new NotFoundError('Nie znaleziono pozycji w tym jadłospisie.');
  const otherDays = current.selected.days.filter(({ day }) => day !== target.day);
  const used = new Map<string, number>();
  for (const { items } of otherDays)
    for (const { meal } of items) used.set(meal.id, (used.get(meal.id) ?? 0) + 1);
  return current.pool.meals
    .filter(
      (meal) =>
        meal.category === target.item.slot &&
        meal.id !== target.item.mealId &&
        (used.get(meal.id) ?? 0) < current.rules.maximumMealRepeats,
    )
    .slice(0, 20)
    .map(({ id, name, calories, proteinG, carbsG, fatG, pricePln }: CandidateMeal) => ({
      id,
      name,
      calories,
      proteinG,
      carbsG,
      fatG,
      pricePln,
    }));
}

export async function undoDraftEdit(deps: Dependencies, input: PlanIdentity) {
  const current = await draft(deps, input);
  const undo = await deps.db.mealPlanUndo.findUnique({ where: { planId: input.id } });
  if (!undo) throw new ConflictError('Brak zapisanej zmiany do cofnięcia.');
  const snapshot = snapshotSchema.parse(undo.items);
  const candidate = replaceItems(current, snapshot);
  return finish(
    deps,
    current,
    candidate,
    new Set(snapshot.filter((item) => item.isLocked).map((item) => item.itemId)),
    'undo',
  );
}
