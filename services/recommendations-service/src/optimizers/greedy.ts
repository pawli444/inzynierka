import { performance } from 'node:perf_hooks';
import type {
  CandidateMeal,
  MealCategory,
  MealPlanCandidate,
  OptimizationProfile,
} from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import type { Optimizer, OptimizerOptions, OptimizerResult } from './types.ts';

export const SLOT_CALORIE_SHARES: Readonly<Record<MealCategory, number>> = Object.freeze({
  BREAKFAST: 0.25,
  SECOND_BREAKFAST: 0.15,
  LUNCH: 0.3,
  SNACK: 0.1,
  DINNER: 0.2,
});

function hasExcludedAllergen(meal: CandidateMeal, excluded: ReadonlySet<string>) {
  return meal.allergenCodes.some((code) => excluded.has(code));
}

function compareCandidates(left: CandidateMeal, right: CandidateMeal, targetCalories: number) {
  const calorieDifference =
    Math.abs(left.calories - targetCalories) - Math.abs(right.calories - targetCalories);
  if (calorieDifference !== 0) return calorieDifference;
  if (left.pricePln !== right.pricePln) return left.pricePln - right.pricePln;
  const leftProteinDensity = left.calories > 0 ? left.proteinG / left.calories : 0;
  const rightProteinDensity = right.calories > 0 ? right.proteinG / right.calories : 0;
  if (leftProteinDensity !== rightProteinDensity) return rightProteinDensity - leftProteinDensity;
  return left.id.localeCompare(right.id);
}

export class GreedyOptimizer implements Optimizer {
  readonly name = 'GREEDY' as const;

  async solve(
    profile: OptimizationProfile,
    mealPool: readonly CandidateMeal[],
    options: OptimizerOptions = {},
  ): Promise<OptimizerResult> {
    const startedAt = performance.now();
    const rules = options.rules ?? DEFAULT_OPTIMIZER_RULES;
    const excluded = new Set(profile.excludedAllergens);
    const allowed = mealPool.filter(
      (meal) => meal.isAvailable !== false && !hasExcludedAllergen(meal, excluded),
    );
    const byCategory = new Map<MealCategory, CandidateMeal[]>();
    for (const slot of rules.slots) {
      const meals = allowed.filter((meal) => meal.category === slot);
      if (!meals.length) {
        return {
          algorithm: this.name,
          status: 'INSUFFICIENT_MEALS',
          plan: null,
          solveTimeMs: performance.now() - startedAt,
          feasible: false,
          evaluation: null,
          message: `No allowed meals for ${slot}`,
        };
      }
      byCategory.set(slot, meals);
    }

    const weeklyUses = new Map<string, number>();
    const plan: MealPlanCandidate = { days: [] };
    for (let day = 1; day <= rules.days; day += 1) {
      const usedToday = new Set<string>();
      const items: MealPlanCandidate['days'][number]['items'] = [];
      let remainingCalories = profile.targetCalories;

      for (const [slotIndex, slot] of rules.slots.entries()) {
        const remainingSlots = rules.slots.slice(slotIndex);
        const remainingShare = remainingSlots.reduce(
          (sum, remainingSlot) => sum + SLOT_CALORIE_SHARES[remainingSlot],
          0,
        );
        const targetCalories =
          remainingShare > 0
            ? Math.max(0, remainingCalories) * (SLOT_CALORIE_SHARES[slot] / remainingShare)
            : Math.max(0, remainingCalories) / Math.max(1, remainingSlots.length);
        const candidates = byCategory
          .get(slot)!
          .filter(
            (meal) =>
              !usedToday.has(meal.id) && (weeklyUses.get(meal.id) ?? 0) < rules.maximumMealRepeats,
          )
          .sort((left, right) => compareCandidates(left, right, targetCalories));
        const selected = candidates[0];
        if (!selected) {
          return {
            algorithm: this.name,
            status: 'INSUFFICIENT_MEALS',
            plan: null,
            solveTimeMs: performance.now() - startedAt,
            feasible: false,
            evaluation: null,
            message: `The repeat limit exhausted category ${slot} on day ${day}`,
          };
        }
        items.push({ slot, meal: selected });
        usedToday.add(selected.id);
        weeklyUses.set(selected.id, (weeklyUses.get(selected.id) ?? 0) + 1);
        remainingCalories -= selected.calories;
      }
      plan.days.push({ day, items });
    }

    const evaluation = evaluatePlan(plan, profile, rules);
    const solveTimeMs = performance.now() - startedAt;
    if (!evaluation.feasible) {
      return {
        algorithm: this.name,
        status: 'NO_FEASIBLE_PLAN',
        plan: null,
        solveTimeMs,
        feasible: false,
        evaluation,
        message: 'Greedy candidate violates hard constraints',
      };
    }
    return {
      algorithm: this.name,
      status: 'FEASIBLE',
      plan,
      solveTimeMs,
      feasible: true,
      evaluation,
    };
  }
}
