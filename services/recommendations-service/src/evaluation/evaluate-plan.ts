import type {
  ConstraintViolation,
  DailyNutritionTotals,
  MealPlanCandidate,
  OptimizationProfile,
  OptimizerRules,
  PlanEvaluation,
} from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from './config.ts';

function assertPositiveFinite(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be positive`);
}

function validateInput(profile: OptimizationProfile, rules: OptimizerRules) {
  assertPositiveFinite(profile.targetCalories, 'targetCalories');
  assertPositiveFinite(profile.targetProteinG, 'targetProteinG');
  assertPositiveFinite(profile.targetCarbsG, 'targetCarbsG');
  assertPositiveFinite(profile.targetFatG, 'targetFatG');
  assertPositiveFinite(profile.weeklyBudgetPln, 'weeklyBudgetPln');
  if (!Number.isInteger(rules.days) || rules.days < 1)
    throw new RangeError('rules.days must be positive');
  if (!rules.slots.length) throw new RangeError('rules.slots cannot be empty');
  if (
    !Number.isFinite(rules.calorieTolerance) ||
    rules.calorieTolerance < 0 ||
    !Number.isFinite(rules.minimumProteinFactor) ||
    rules.minimumProteinFactor < 0 ||
    !Number.isFinite(rules.maximumFatFactor) ||
    rules.maximumFatFactor < 0 ||
    !Number.isInteger(rules.maximumMealRepeats) ||
    rules.maximumMealRepeats < 1
  ) {
    throw new RangeError('Optimizer rules contain an invalid constraint value');
  }
  const weights = Object.values(rules.weights);
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    throw new RangeError('Objective weights must be finite and non-negative');
  }
}

const normalizedGap = (actual: number, limit: number) => Math.abs(actual - limit) / limit;

/**
 * Pure, solver-independent implementation of C1-C9 and the shared objective Z.
 * It never reads a database, a clock, random state, or environment variables.
 */
export function evaluatePlan(
  plan: MealPlanCandidate,
  profile: OptimizationProfile,
  rules: OptimizerRules = DEFAULT_OPTIMIZER_RULES,
): PlanEvaluation {
  validateInput(profile, rules);
  const violations: ConstraintViolation[] = [];
  const canonicalDays = new Map<number, MealPlanCandidate['days'][number]>();

  for (const day of plan.days) {
    if (!Number.isInteger(day.day) || day.day < 1 || day.day > rules.days) {
      violations.push({
        constraint: 'C1',
        code: 'INVALID_DAY',
        message: `Day ${day.day} is outside 1..${rules.days}`,
        magnitude: 1,
        day: day.day,
      });
      continue;
    }
    if (canonicalDays.has(day.day)) {
      violations.push({
        constraint: 'C1',
        code: 'DUPLICATE_DAY',
        message: `Day ${day.day} occurs more than once`,
        magnitude: 1,
        day: day.day,
      });
      continue;
    }
    canonicalDays.set(day.day, day);
  }
  if (canonicalDays.size !== rules.days) {
    violations.push({
      constraint: 'C1',
      code: 'DAY_COUNT',
      message: `Expected ${rules.days} distinct days, received ${canonicalDays.size}`,
      magnitude: Math.abs(rules.days - canonicalDays.size),
    });
  }

  const excludedAllergens = new Set(profile.excludedAllergens);
  const mealUses = new Map<string, number>();
  const dailyTotals: DailyNutritionTotals[] = [];

  for (let dayNumber = 1; dayNumber <= rules.days; dayNumber += 1) {
    const day = canonicalDays.get(dayNumber);
    const items = day?.items ?? [];
    const slots = new Map<string, typeof items>();
    for (const item of items) {
      const entries = slots.get(item.slot) ?? [];
      entries.push(item);
      slots.set(item.slot, entries);
      if (!rules.slots.includes(item.slot)) {
        violations.push({
          constraint: 'C1',
          code: 'UNKNOWN_SLOT',
          message: `Unknown slot ${item.slot} on day ${dayNumber}`,
          magnitude: 1,
          day: dayNumber,
          slot: item.slot,
        });
      }
      if (item.meal.category !== item.slot) {
        violations.push({
          constraint: 'C1',
          code: 'WRONG_CATEGORY',
          message: `Meal ${item.meal.id} does not belong to slot ${item.slot}`,
          magnitude: 1,
          day: dayNumber,
          slot: item.slot,
          mealId: item.meal.id,
        });
      }
    }
    for (const slot of rules.slots) {
      const count = slots.get(slot)?.length ?? 0;
      if (count !== 1) {
        violations.push({
          constraint: 'C1',
          code: 'SLOT_CARDINALITY',
          message: `Day ${dayNumber}, slot ${slot}: expected one meal, received ${count}`,
          magnitude: Math.abs(count - 1),
          day: dayNumber,
          slot,
          actual: count,
          limit: 1,
        });
      }
    }

    const totals = items.reduce<DailyNutritionTotals>(
      (sum, { meal }) => {
        sum.calories += meal.calories;
        sum.proteinG += meal.proteinG;
        sum.carbsG += meal.carbsG;
        sum.fatG += meal.fatG;
        sum.costPln += meal.pricePln;
        return sum;
      },
      { day: dayNumber, calories: 0, proteinG: 0, carbsG: 0, fatG: 0, costPln: 0 },
    );
    dailyTotals.push(totals);

    const calorieMinimum = profile.targetCalories * (1 - rules.calorieTolerance);
    const calorieMaximum = profile.targetCalories * (1 + rules.calorieTolerance);
    if (totals.calories < calorieMinimum) {
      violations.push({
        constraint: 'C3',
        code: 'CALORIES_BELOW_MINIMUM',
        message: `Day ${dayNumber} is below the calorie corridor`,
        magnitude: normalizedGap(totals.calories, calorieMinimum),
        day: dayNumber,
        actual: totals.calories,
        limit: calorieMinimum,
      });
    } else if (totals.calories > calorieMaximum) {
      violations.push({
        constraint: 'C3',
        code: 'CALORIES_ABOVE_MAXIMUM',
        message: `Day ${dayNumber} is above the calorie corridor`,
        magnitude: normalizedGap(totals.calories, calorieMaximum),
        day: dayNumber,
        actual: totals.calories,
        limit: calorieMaximum,
      });
    }

    const proteinMinimum = profile.targetProteinG * rules.minimumProteinFactor;
    if (totals.proteinG < proteinMinimum) {
      violations.push({
        constraint: 'C4',
        code: 'PROTEIN_BELOW_MINIMUM',
        message: `Day ${dayNumber} is below the protein minimum`,
        magnitude: normalizedGap(totals.proteinG, proteinMinimum),
        day: dayNumber,
        actual: totals.proteinG,
        limit: proteinMinimum,
      });
    }

    const fatMaximum = profile.targetFatG * rules.maximumFatFactor;
    if (totals.fatG > fatMaximum) {
      violations.push({
        constraint: 'C5',
        code: 'FAT_ABOVE_MAXIMUM',
        message: `Day ${dayNumber} exceeds the fat maximum`,
        magnitude: normalizedGap(totals.fatG, fatMaximum),
        day: dayNumber,
        actual: totals.fatG,
        limit: fatMaximum,
      });
    }

    const dailyUses = new Map<string, number>();
    for (const { meal, slot } of items) {
      mealUses.set(meal.id, (mealUses.get(meal.id) ?? 0) + 1);
      dailyUses.set(meal.id, (dailyUses.get(meal.id) ?? 0) + 1);
      const forbidden = [
        ...new Set(meal.allergenCodes.filter((code) => excludedAllergens.has(code))),
      ];
      if (forbidden.length) {
        violations.push({
          constraint: 'C6',
          code: 'EXCLUDED_ALLERGEN',
          message: `Meal ${meal.id} contains excluded allergens: ${forbidden.join(', ')}`,
          magnitude: forbidden.length,
          day: dayNumber,
          slot,
          mealId: meal.id,
        });
      }
    }
    for (const [mealId, count] of dailyUses) {
      if (count > 1) {
        violations.push({
          constraint: 'C8',
          code: 'DAILY_REPEAT',
          message: `Meal ${mealId} occurs ${count} times on day ${dayNumber}`,
          magnitude: count - 1,
          day: dayNumber,
          mealId,
          actual: count,
          limit: 1,
        });
      }
    }
  }

  for (const [mealId, count] of mealUses) {
    if (count > rules.maximumMealRepeats) {
      violations.push({
        constraint: 'C7',
        code: 'WEEKLY_REPEAT_LIMIT',
        message: `Meal ${mealId} occurs ${count} times during the week`,
        magnitude: count - rules.maximumMealRepeats,
        mealId,
        actual: count,
        limit: rules.maximumMealRepeats,
      });
    }
  }

  const totalCost = dailyTotals.reduce((sum, day) => sum + day.costPln, 0);
  if (totalCost > profile.weeklyBudgetPln) {
    violations.push({
      constraint: 'C9',
      code: 'WEEKLY_BUDGET_EXCEEDED',
      message: 'Plan exceeds the weekly budget',
      magnitude: normalizedGap(totalCost, profile.weeklyBudgetPln),
      actual: totalCost,
      limit: profile.weeklyBudgetPln,
    });
  }

  const calorieError =
    dailyTotals.reduce(
      (sum, day) => sum + Math.abs(day.calories - profile.targetCalories) / profile.targetCalories,
      0,
    ) / rules.days;
  const macroError =
    dailyTotals.reduce(
      (sum, day) =>
        sum +
        Math.abs(day.proteinG - profile.targetProteinG) / profile.targetProteinG +
        Math.abs(day.carbsG - profile.targetCarbsG) / profile.targetCarbsG +
        Math.abs(day.fatG - profile.targetFatG) / profile.targetFatG,
      0,
    ) /
    (rules.days * 3);
  const totalSlots = dailyTotals.reduce(
    (sum, { day }) => sum + (canonicalDays.get(day)?.items.length ?? 0),
    0,
  );
  const uniqueMeals = mealUses.size;
  const diversityScore = totalSlots ? uniqueMeals / totalSlots : 0;
  const diversityEntropy = totalSlots
    ? Math.max(
        0,
        -[...mealUses.values()].reduce((sum, count) => {
          const probability = count / totalSlots;
          return sum + probability * Math.log(probability);
        }, 0),
      )
    : 0;
  const normalizedDiversityEntropy =
    totalSlots > 1 ? diversityEntropy / Math.log(totalSlots) : totalSlots === 1 ? 1 : 0;
  const objectiveValue =
    rules.weights.calories * calorieError +
    rules.weights.cost * (totalCost / profile.weeklyBudgetPln) +
    rules.weights.macros * macroError;

  return {
    calorieMape: calorieError * 100,
    macroMape: macroError * 100,
    totalCost,
    diversityScore,
    diversityEntropy,
    normalizedDiversityEntropy,
    uniqueMeals,
    totalSlots,
    constraintViolations: violations,
    feasible: violations.length === 0,
    objectiveValue,
    dailyTotals,
  };
}
