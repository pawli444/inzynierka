import { z } from 'zod';
import { orderMealSlots } from '@nutriplan/contracts';
import { firstDeliveryDate, firstSubscriptionMonday } from '../api/meal-plans';

export const weekSlot = z.enum(orderMealSlots);
export const mealChoice = z.object({
  id: z.uuid(),
  name: z.string(),
  pricePln: z.int().nonnegative(),
  calories: z.number().nonnegative(),
});
const weekDraft = z.object({
  start: z.iso.date(),
  days: z.array(z.partialRecord(weekSlot, mealChoice)).length(7),
});
export type WeekDraft = z.infer<typeof weekDraft>;

const storageKey = (userId: string) => `nutriplan:manual-week:${userId}`;
const dateFormat = new Intl.DateTimeFormat('pl-PL', {
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
  timeZone: 'UTC',
});
export function weekDraftDay(start: string, index: number) {
  if (!weekDraft.shape.start.safeParse(start).success) return `Dzień ${index + 1}`;
  return dateFormat.format(new Date(Date.parse(start) + index * 86400000));
}

export function loadWeekDraft(userId: string, recurring = false): WeekDraft {
  try {
    const parsed = weekDraft.safeParse(
      JSON.parse(sessionStorage.getItem(storageKey(userId)) ?? 'null'),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // The builder is still usable when browser storage is unavailable.
  }
  return {
    start: recurring ? firstSubscriptionMonday() : firstDeliveryDate(),
    days: Array.from({ length: 7 }, () => ({})),
  };
}

export function storeWeekDraft(userId: string, draft: WeekDraft | null) {
  try {
    const key = storageKey(userId);
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    // The current page still retains its selections.
  }
}
export function weekChoiceCount(draft: WeekDraft) {
  return draft.days.reduce((sum, day) => sum + Object.keys(day).length, 0);
}
