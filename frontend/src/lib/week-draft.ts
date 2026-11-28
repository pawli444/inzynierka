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

export const weekDraftStorageKey = (userId: string) => `nutriplan:manual-week:${userId}`;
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

export function emptyWeekDraft(recurring = false): WeekDraft {
  return {
    start: recurring ? firstSubscriptionMonday() : firstDeliveryDate(),
    days: Array.from({ length: 7 }, () => ({})),
  };
}

export function loadWeekDraft(userId: string, recurring = false): WeekDraft {
  const key = weekDraftStorageKey(userId);
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    try {
      const raw = window[storage].getItem(key);
      if (!raw) continue;
      const parsed = weekDraft.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      if (storage === 'sessionStorage') storeWeekDraft(userId, parsed.data);
      return parsed.data;
    } catch {
      // The other store may still be available.
    }
  }
  return emptyWeekDraft(recurring);
}

export function storeWeekDraft(userId: string, draft: WeekDraft | null) {
  const key = weekDraftStorageKey(userId);
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    try {
      if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
      else sessionStorage.removeItem(key);
    } catch {
      // Current tab can still keep the selection in React state.
    }
    return;
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    // The persistent copy was saved.
  }
}
export function weekChoiceCount(draft: WeekDraft) {
  return draft.days.reduce((sum, day) => sum + Object.keys(day).length, 0);
}
