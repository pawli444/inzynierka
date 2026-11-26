import type { LP } from 'glpk.js/node';
import type {
  CandidateMeal,
  MealCategory,
  MealPlanCandidate,
  OptimizationProfile,
  OptimizerRules,
} from '../domain/types.ts';
import { fixedMealIndices } from './fixed-assignments.ts';
import type { FixedAssignment } from './types.ts';

// Stable public GLPK constants. glpk.js is pinned and the POC verifies this API.
const GLP_MIN = 1;
const GLP_LO = 2;
const GLP_UP = 3;
const GLP_DB = 4;
const GLP_FX = 5;

type LinearVariable = { name: string; coef: number };
type LinearConstraint = LP['subjectTo'][number];

export interface MilpAssignment {
  variable: string;
  day: number;
  slot: MealCategory;
  meal: CandidateMeal;
}

export interface MilpModelStats {
  variables: number;
  binaryVariables: number;
  continuousVariables: number;
  constraints: number;
}

export interface BuiltMilpModel {
  problem: LP;
  assignments: MilpAssignment[];
  stats: MilpModelStats;
}

export interface ProvenInfeasibility {
  constraints: string[];
  message: string;
}

const variableName = (mealIndex: number, day: number, slotIndex: number) =>
  `x_${mealIndex}_${day}_${slotIndex}`;
const calorieDeviationName = (day: number, sign: 'pos' | 'neg') => `cal_${sign}_${day}`;
const macroDeviationName = (macro: 'protein' | 'carbs' | 'fat', day: number, sign: 'pos' | 'neg') =>
  `${macro}_${sign}_${day}`;

function assertModelInputs(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
) {
  const positiveProfileValues: Array<[string, number]> = [
    ['targetCalories', profile.targetCalories],
    ['targetProteinG', profile.targetProteinG],
    ['targetCarbsG', profile.targetCarbsG],
    ['targetFatG', profile.targetFatG],
    ['weeklyBudgetPln', profile.weeklyBudgetPln],
  ];
  for (const [name, value] of positiveProfileValues) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be positive`);
  }
  if (!Number.isInteger(rules.days) || rules.days < 1) {
    throw new RangeError('rules.days must be a positive integer');
  }
  if (!rules.slots.length) throw new RangeError('rules.slots cannot be empty');
  if (new Set(rules.slots).size !== rules.slots.length) {
    throw new RangeError('rules.slots must be unique');
  }
  const ids = new Set<string>();
  for (const meal of meals) {
    if (ids.has(meal.id)) throw new RangeError(`Duplicate meal ID: ${meal.id}`);
    ids.add(meal.id);
    for (const [name, value] of [
      ['pricePln', meal.pricePln],
      ['calories', meal.calories],
      ['proteinG', meal.proteinG],
      ['carbsG', meal.carbsG],
      ['fatG', meal.fatG],
    ] as const) {
      if (!Number.isFinite(value) || value < 0) {
        throw new RangeError(`Meal ${meal.id} has invalid ${name}`);
      }
    }
  }
}

/** Applies defensive hard filters even when the caller already used I-032. */
export function prepareMilpMealPool(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
): CandidateMeal[] {
  const excludedAllergens = new Set(profile.excludedAllergens);
  const requiredTags = profile.requiredDietTags ?? [];
  const dislikedIngredients = new Set(profile.dislikedIngredientCodes ?? []);
  return meals.filter(
    (meal) =>
      meal.isAvailable !== false &&
      !meal.allergenCodes.some((code) => excludedAllergens.has(code)) &&
      requiredTags.every((tag) => meal.dietTags?.includes(tag)) &&
      !meal.ingredientCodes?.some((code) => dislikedIngredients.has(code)),
  );
}

/**
 * Cheap lower/upper-bound proofs. A returned reason is a mathematical proof,
 * not merely a heuristic failure, so it is safe to report INFEASIBLE.
 */
export function proveSimpleInfeasibility(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
): ProvenInfeasibility | null {
  const bySlot = new Map(
    rules.slots.map((slot) => [slot, meals.filter((meal) => meal.category === slot)] as const),
  );
  const emptySlots = rules.slots.filter((slot) => bySlot.get(slot)!.length === 0);
  if (emptySlots.length) {
    return {
      constraints: ['C1', 'C6'],
      message: `C1/C6 cannot be satisfied: no allowed meal for ${emptySlots.join(', ')}`,
    };
  }
  const repeatShortage = rules.slots.filter(
    (slot) => bySlot.get(slot)!.length * rules.maximumMealRepeats < rules.days,
  );
  if (repeatShortage.length) {
    return {
      constraints: ['C1', 'C7'],
      message: `C1/C7 cannot be satisfied with the weekly repeat limit for ${repeatShortage.join(', ')}`,
    };
  }

  const sumSlotExtreme = (selector: (meal: CandidateMeal) => number, direction: 'min' | 'max') =>
    rules.slots.reduce((sum, slot) => {
      const values = bySlot.get(slot)!.map(selector);
      return sum + (direction === 'min' ? Math.min(...values) : Math.max(...values));
    }, 0);

  const minimumCalories = sumSlotExtreme((meal) => meal.calories, 'min');
  const maximumCalories = sumSlotExtreme((meal) => meal.calories, 'max');
  const corridorMinimum = profile.targetCalories * (1 - rules.calorieTolerance);
  const corridorMaximum = profile.targetCalories * (1 + rules.calorieTolerance);
  if (maximumCalories < corridorMinimum || minimumCalories > corridorMaximum) {
    return {
      constraints: ['C3'],
      message: `C3 cannot be satisfied: achievable daily calories are ${minimumCalories}..${maximumCalories}, required corridor is ${corridorMinimum}..${corridorMaximum}`,
    };
  }

  const maximumProtein = sumSlotExtreme((meal) => meal.proteinG, 'max');
  const proteinMinimum = profile.targetProteinG * rules.minimumProteinFactor;
  if (maximumProtein < proteinMinimum) {
    return {
      constraints: ['C4'],
      message: `C4 cannot be satisfied: at most ${maximumProtein} g protein is available, ${proteinMinimum} g is required`,
    };
  }

  const minimumFat = sumSlotExtreme((meal) => meal.fatG, 'min');
  const fatMaximum = profile.targetFatG * rules.maximumFatFactor;
  if (minimumFat > fatMaximum) {
    return {
      constraints: ['C5'],
      message: `C5 cannot be satisfied: every daily selection has at least ${minimumFat} g fat, limit is ${fatMaximum} g`,
    };
  }

  const weeklyCostLowerBound = sumSlotExtreme((meal) => meal.pricePln, 'min') * rules.days;
  if (weeklyCostLowerBound > profile.weeklyBudgetPln) {
    return {
      constraints: ['C9'],
      message: `C9 cannot be satisfied: weekly cost is at least ${weeklyCostLowerBound}, budget is ${profile.weeklyBudgetPln}`,
    };
  }
  return null;
}

function dailyVariables(assignments: readonly MilpAssignment[], day: number): MilpAssignment[] {
  return assignments.filter((assignment) => assignment.day === day);
}

function nutritionBalanceConstraint(
  name: string,
  variables: readonly MilpAssignment[],
  selector: (meal: CandidateMeal) => number,
  positiveDeviation: string,
  negativeDeviation: string,
  target: number,
): LinearConstraint {
  return {
    name,
    vars: [
      ...variables.map(({ variable, meal }) => ({ name: variable, coef: selector(meal) })),
      { name: positiveDeviation, coef: -1 },
      { name: negativeDeviation, coef: 1 },
    ],
    bnds: { type: GLP_FX, lb: target, ub: target },
  };
}

export function buildMilpModel(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
  fixed: readonly FixedAssignment[] = [],
  objectiveUpperBound?: number,
): BuiltMilpModel {
  assertModelInputs(meals, profile, rules);
  const assignments: MilpAssignment[] = [];
  const binaryVariables: string[] = [];
  const objectiveVariables: LinearVariable[] = [];
  const constraints: LinearConstraint[] = [];
  const bounds: NonNullable<LP['bounds']> = [];
  const fixedIndices = fixedMealIndices(fixed, meals, rules);

  for (let day = 1; day <= rules.days; day += 1) {
    for (const [slotIndex, slot] of rules.slots.entries()) {
      const slotAssignments: MilpAssignment[] = [];
      const fixedIndex = fixedIndices.get((day - 1) * rules.slots.length + slotIndex);
      for (const [mealIndex, meal] of meals.entries()) {
        if (meal.category !== slot || (fixedIndex !== undefined && fixedIndex !== mealIndex))
          continue;
        const variable = variableName(mealIndex, day, slotIndex);
        const assignment = { variable, day, slot, meal };
        assignments.push(assignment);
        slotAssignments.push(assignment);
        binaryVariables.push(variable);
        objectiveVariables.push({
          name: variable,
          coef: (rules.weights.cost * meal.pricePln) / profile.weeklyBudgetPln,
        });
      }
      constraints.push({
        name: `c1_one_${day}_${slotIndex}`,
        vars: slotAssignments.map(({ variable }) => ({ name: variable, coef: 1 })),
        bnds: { type: GLP_FX, lb: 1, ub: 1 },
      });
    }

    const dayAssignments = dailyVariables(assignments, day);
    const calPos = calorieDeviationName(day, 'pos');
    const calNeg = calorieDeviationName(day, 'neg');
    objectiveVariables.push(
      { name: calPos, coef: rules.weights.calories / (rules.days * profile.targetCalories) },
      { name: calNeg, coef: rules.weights.calories / (rules.days * profile.targetCalories) },
    );
    bounds.push(
      { name: calPos, type: GLP_LO, lb: 0, ub: 0 },
      { name: calNeg, type: GLP_LO, lb: 0, ub: 0 },
    );
    constraints.push(
      nutritionBalanceConstraint(
        `c2_calorie_balance_${day}`,
        dayAssignments,
        (meal) => meal.calories,
        calPos,
        calNeg,
        profile.targetCalories,
      ),
      {
        name: `c3_calorie_corridor_${day}`,
        vars: dayAssignments.map(({ variable, meal }) => ({
          name: variable,
          coef: meal.calories,
        })),
        bnds: {
          type: GLP_DB,
          lb: profile.targetCalories * (1 - rules.calorieTolerance),
          ub: profile.targetCalories * (1 + rules.calorieTolerance),
        },
      },
      {
        name: `c4_protein_minimum_${day}`,
        vars: dayAssignments.map(({ variable, meal }) => ({
          name: variable,
          coef: meal.proteinG,
        })),
        bnds: {
          type: GLP_LO,
          lb: profile.targetProteinG * rules.minimumProteinFactor,
          ub: 0,
        },
      },
      {
        name: `c5_fat_maximum_${day}`,
        vars: dayAssignments.map(({ variable, meal }) => ({ name: variable, coef: meal.fatG })),
        bnds: { type: GLP_UP, lb: 0, ub: profile.targetFatG * rules.maximumFatFactor },
      },
    );

    const macros = [
      ['protein', profile.targetProteinG, (meal: CandidateMeal) => meal.proteinG],
      ['carbs', profile.targetCarbsG, (meal: CandidateMeal) => meal.carbsG],
      ['fat', profile.targetFatG, (meal: CandidateMeal) => meal.fatG],
    ] as const;
    for (const [macro, target, selector] of macros) {
      const positive = macroDeviationName(macro, day, 'pos');
      const negative = macroDeviationName(macro, day, 'neg');
      const coefficient = rules.weights.macros / (3 * rules.days * target);
      objectiveVariables.push(
        { name: positive, coef: coefficient },
        { name: negative, coef: coefficient },
      );
      bounds.push(
        { name: positive, type: GLP_LO, lb: 0, ub: 0 },
        { name: negative, type: GLP_LO, lb: 0, ub: 0 },
      );
      constraints.push(
        nutritionBalanceConstraint(
          `macro_${macro}_balance_${day}`,
          dayAssignments,
          selector,
          positive,
          negative,
          target,
        ),
      );
    }
  }

  for (const meal of meals) {
    const mealAssignments = assignments.filter((assignment) => assignment.meal.id === meal.id);
    if (fixed.length && !mealAssignments.length) continue;
    constraints.push({
      name: `c7_weekly_repeat_${mealAssignments[0]?.variable ?? meal.id}`,
      vars: mealAssignments.map(({ variable }) => ({ name: variable, coef: 1 })),
      bnds: { type: GLP_UP, lb: 0, ub: rules.maximumMealRepeats },
    });
    for (let day = 1; day <= rules.days; day += 1) {
      const dailyAssignments = mealAssignments.filter((assignment) => assignment.day === day);
      if (fixed.length && !dailyAssignments.length) continue;
      constraints.push({
        name: `c8_daily_repeat_${mealAssignments[0]?.variable ?? meal.id}_${day}`,
        vars: dailyAssignments.map(({ variable }) => ({ name: variable, coef: 1 })),
        bnds: { type: GLP_UP, lb: 0, ub: 1 },
      });
    }
  }

  constraints.push({
    name: 'c9_weekly_budget',
    vars: assignments.map(({ variable, meal }) => ({ name: variable, coef: meal.pricePln })),
    bnds: { type: GLP_UP, lb: 0, ub: profile.weeklyBudgetPln },
  });

  if (objectiveUpperBound !== undefined) {
    if (!Number.isFinite(objectiveUpperBound) || objectiveUpperBound < 0) {
      throw new RangeError('Objective upper bound must be finite and nonnegative');
    }
    constraints.push({
      name: 'incumbent_objective_upper_bound',
      vars: objectiveVariables.map((variable) => ({ ...variable })),
      bnds: { type: GLP_UP, lb: 0, ub: objectiveUpperBound },
    });
  }

  const problem: LP = {
    name: 'nutriplan_meal_plan',
    objective: { direction: GLP_MIN, name: 'normalized_objective', vars: objectiveVariables },
    subjectTo: constraints,
    bounds,
    binaries: binaryVariables,
  };
  return {
    problem,
    assignments,
    stats: {
      variables: binaryVariables.length + bounds.length,
      binaryVariables: binaryVariables.length,
      continuousVariables: bounds.length,
      constraints: constraints.length,
    },
  };
}

export function mapMilpSolution(
  assignments: readonly MilpAssignment[],
  values: Readonly<Record<string, number>>,
  rules: OptimizerRules,
): MealPlanCandidate {
  const selected = assignments.filter(({ variable }) => (values[variable] ?? 0) > 0.5);
  return {
    days: Array.from({ length: rules.days }, (_, dayIndex) => {
      const day = dayIndex + 1;
      return {
        day,
        items: rules.slots.flatMap((slot) => {
          const assignment = selected.find(
            (candidate) => candidate.day === day && candidate.slot === slot,
          );
          return assignment ? [{ slot, meal: assignment.meal }] : [];
        }),
      };
    }),
  };
}
