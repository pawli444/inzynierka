import { z } from 'zod';
import axios from 'axios';
import { orderMealSlots } from '@nutriplan/contracts';
import { api } from './http';
const numeric = z
  .union([z.number(), z.string().min(1)])
  .transform(Number)
  .pipe(z.number().finite().nonnegative());
const totals = { calories: numeric, proteinG: numeric, carbsG: numeric, fatG: numeric };
const item = z.object({
  id: z.uuid().optional(),
  isLocked: z.boolean().optional(),
  slot: z.enum(orderMealSlots),
  mealId: z.uuid(),
  mealName: z.string().min(1),
  pricePln: z.number().int().nonnegative(),
  ...totals,
});
export const planSchema = z
  .object({
    id: z.uuid(),
    editRevision: z.number().int().nonnegative().optional(),
    canUndo: z.boolean().optional(),
    status: z.enum(['DRAFT', 'ACCEPTED', 'ORDERED', 'ARCHIVED']),
    weekStart: z.iso.datetime(),
    feasible: z.literal(true),
    totalCostPln: z.number().int().nonnegative(),
    targetCalories: z.number().positive(),
    days: z
      .array(
        z.object({
          dayOfWeek: z.number().int().min(1).max(7),
          date: z.iso.datetime(),
          ...totals,
          items: z.array(item).length(5),
        }),
      )
      .length(7),
  })
  .superRefine((plan, ctx) => {
    if (new Set(plan.days.map((day) => day.dayOfWeek)).size !== 7)
      ctx.addIssue({ code: 'custom', message: 'Incomplete plan' });
    for (const day of plan.days) {
      const expected = new Date(
        Date.parse(plan.weekStart) + (day.dayOfWeek - 1) * 86400000,
      ).toISOString();
      if (day.date !== expected || new Set(day.items.map((meal) => meal.slot)).size !== 5)
        ctx.addIssue({ code: 'custom', message: 'Incomplete plan day' });
    }
  });
export type MealPlan = z.infer<typeof planSchema>;
export const savedPeriodKey = (userId: string | undefined) =>
  `nutriplan:last-plan-period:${userId}`;

export async function getSavedPlans(page: number, signal?: AbortSignal) {
  return z
    .object({
      items: z.array(
        z.object({
          id: z.uuid(),
          weekStart: z.iso.datetime(),
          status: planSchema.shape.status,
        }),
      ),
      total: z.int().nonnegative(),
      page: z.int().positive(),
      limit: z.int().positive(),
    })
    .parse((await api.get('/meal-plans', { params: { page }, signal })).data.data);
}

export async function getCurrentPlan(signal?: AbortSignal) {
  try {
    return planSchema.parse((await api.get('/meal-plans/current', { signal })).data.data);
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  }
}

export async function removeMealDraft(id: string) {
  await api.delete(`/meal-plans/${id}`);
}

export async function getDraftPlans(signal?: AbortSignal) {
  const result = await getSavedPlans(1, signal);
  const today = new Date().toISOString().slice(0, 10);
  return result.items.filter(
    (item) => item.status === 'DRAFT' && item.weekStart.slice(0, 10) >= today,
  );
}

const editMetrics = z.object({
  totalCostPln: z.number().int().nonnegative(),
  objectiveValue: numeric,
  days: z
    .array(z.object({ day: z.number().int().min(1).max(7), costPln: numeric, ...totals }))
    .length(7),
});
const planEdit = z.object({
  plan: planSchema.nullable(),
  canUndo: z.boolean(),
  previewFingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  comparison: z.object({ before: editMetrics, after: editMetrics }),
  changes: z.array(
    z.object({
      day: z.number().int().min(1).max(7),
      slot: z.enum(orderMealSlots),
      from: z.string(),
      to: z.string(),
    }),
  ),
});
const alternatives = z.array(
  z.object({ id: z.uuid(), name: z.string(), pricePln: numeric, ...totals }),
);
export type PlanEdit = z.infer<typeof planEdit>;
export type MealAlternative = z.infer<typeof alternatives>[number];

export async function getMealAlternatives(id: string, itemId: string, signal?: AbortSignal) {
  return alternatives.parse(
    (await api.get(`/meal-plans/${id}/items/${itemId}/alternatives`, { signal })).data.data,
  );
}

async function edit(path: string, body: object, id: string, preview = false): Promise<PlanEdit> {
  const result = planEdit.parse((await api.post(path, body)).data.data);
  if (preview ? result.plan !== null || !result.previewFingerprint : result.plan?.id !== id)
    throw new Error('Plan edit response does not match the request');
  return result;
}

export function swapDraftMeal(
  id: string,
  itemId: string,
  input: {
    expectedRevision: number;
    mealId: string;
    lockedItemIds: string[];
    preview?: boolean;
    expectedPreview?: string;
  },
) {
  return edit(`/meal-plans/${id}/items/${itemId}/swap`, input, id, input.preview);
}

export function reoptimizeDraft(
  id: string,
  expectedRevision: number,
  lockedItemIds: string[],
  day: number,
) {
  return edit(`/meal-plans/${id}/reoptimize`, { expectedRevision, lockedItemIds, day }, id);
}

export function undoDraftEdit(id: string, expectedRevision: number) {
  return edit(`/meal-plans/${id}/undo`, { expectedRevision }, id);
}

export const explanationSchema = z.object({
  feasible: z.literal(true),
  constraintViolations: z.array(z.unknown()).length(0),
  targets: z.object({
    calories: z.number().positive(),
    proteinG: z.number().positive(),
    carbsG: z.number().positive(),
    fatG: z.number().positive(),
  }),
  totalCostPln: z.number().int().nonnegative(),
  weeklyBudgetPln: z.number().int().positive(),
  uniqueMeals: z.number().int().positive(),
  days: z
    .array(
      z.object({
        day: z.number().int().min(1).max(7),
        costPln: z.number().int().nonnegative(),
        ...totals,
      }),
    )
    .length(7),
});
export interface PlanBundle {
  plan: MealPlan;
  explanation: z.infer<typeof explanationSchema>;
}
export async function getPlanBundle(id: string, signal?: AbortSignal): Promise<PlanBundle> {
  const [stored, details] = await Promise.all([
    api.get(`/meal-plans/${id}`, { signal }),
    api.get(`/meal-plans/${id}/explanation`, { signal }),
  ]);
  const plan = planSchema.parse(stored.data.data);
  const explanation = explanationSchema.parse(details.data.data.deterministic);
  const close = (a: number, b: number) => Math.abs(a - b) < 0.1;
  if (
    plan.id !== id ||
    explanation.totalCostPln > explanation.weeklyBudgetPln ||
    explanation.totalCostPln !== plan.totalCostPln ||
    explanation.targets.calories !== plan.targetCalories ||
    new Set(explanation.days.map((day) => day.day)).size !== 7
  )
    throw new Error('Plan verification failed');
  for (const day of plan.days) {
    const checked = explanation.days.find((value) => value.day === day.dayOfWeek)!;
    for (const key of ['calories', 'proteinG', 'carbsG', 'fatG'] as const) {
      if (
        !close(checked[key], day[key]) ||
        !close(
          day.items.reduce((sum, meal) => sum + meal[key], 0),
          day[key],
        )
      )
        throw new Error('Plan totals mismatch');
    }
    if (day.items.reduce((sum, meal) => sum + meal.pricePln, 0) !== checked.costPln)
      throw new Error('Plan cost mismatch');
  }
  if (explanation.days.reduce((sum, day) => sum + day.costPln, 0) !== plan.totalCostPln)
    throw new Error('Plan cost mismatch');
  return { plan, explanation };
}
export async function generateMealPlan(
  weekStart: string,
  selections?: Array<Partial<Record<(typeof orderMealSlots)[number], string>>>,
) {
  const plan = planSchema.parse(
    (await api.post('/meal-plans/generate', { weekStart, ...(selections && { selections }) })).data
      .data,
  );
  if (plan.weekStart.slice(0, 10) !== weekStart) throw new Error('Plan date mismatch');
  return plan;
}
export async function acceptMealPlan(id: string) {
  return planSchema.parse((await api.patch(`/meal-plans/${id}/accept`)).data.data);
}
export function firstDeliveryDate(now = new Date()) {
  const earliest = new Date(now.getTime() + 48 * 3600000);
  const midnight = new Date(earliest.toISOString().slice(0, 10));
  if (earliest.getTime() > midnight.getTime()) midnight.setUTCDate(midnight.getUTCDate() + 1);
  return midnight.toISOString().slice(0, 10);
}

export function firstSubscriptionMonday(now = new Date()) {
  const date = new Date(firstDeliveryDate(now));
  date.setUTCDate(date.getUTCDate() + ((8 - date.getUTCDay()) % 7));
  return date.toISOString().slice(0, 10);
}
