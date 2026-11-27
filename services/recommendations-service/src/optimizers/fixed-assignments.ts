import type { CandidateMeal, MealPlanCandidate, OptimizerRules } from '../domain/types.ts';
import type { FixedAssignment } from './types.ts';

export function fixedMealIndices(
  assignments: readonly FixedAssignment[],
  meals: readonly CandidateMeal[],
  rules: OptimizerRules,
) {
  const fixed = new Map<number, number>();
  for (const { day, slot, mealId } of assignments) {
    const slotIndex = rules.slots.indexOf(slot);
    const mealIndex = meals.findIndex((meal) => meal.id === mealId && meal.category === slot);
    const position = (day - 1) * rules.slots.length + slotIndex;
    if (
      !Number.isInteger(day) ||
      day < 1 ||
      day > rules.days ||
      slotIndex < 0 ||
      mealIndex < 0 ||
      fixed.has(position)
    )
      throw new RangeError('Fixed meal assignment is invalid or unavailable');
    fixed.set(position, mealIndex);
  }
  return fixed;
}

export function respectsFixedAssignments(
  plan: MealPlanCandidate,
  fixed: readonly FixedAssignment[],
) {
  return fixed.every(({ day, slot, mealId }) =>
    plan.days
      .find((entry) => entry.day === day)
      ?.items.some((item) => item.slot === slot && item.meal.id === mealId),
  );
}
