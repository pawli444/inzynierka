import { MEAL_SLOTS, type OptimizerRules } from '../domain/types.ts';

export const DEFAULT_OPTIMIZER_RULES: Readonly<OptimizerRules> = Object.freeze({
  days: 7,
  slots: MEAL_SLOTS,
  calorieTolerance: 0.08,
  minimumProteinFactor: 0.85,
  maximumFatFactor: 1.15,
  maximumMealRepeats: 2,
  weights: Object.freeze({ calories: 0.5, cost: 0.2, macros: 0.3 }),
});

function numberFromEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  { min, max }: { min: number; max: number },
) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}`);
  }
  return value;
}

export function loadOptimizerRules(env: NodeJS.ProcessEnv = process.env): OptimizerRules {
  const weights = {
    calories: numberFromEnv(env, 'OBJECTIVE_WEIGHT_CALORIES', 0.5, { min: 0, max: 1 }),
    cost: numberFromEnv(env, 'OBJECTIVE_WEIGHT_COST', 0.2, { min: 0, max: 1 }),
    macros: numberFromEnv(env, 'OBJECTIVE_WEIGHT_MACROS', 0.3, { min: 0, max: 1 }),
  };
  const weightSum = weights.calories + weights.cost + weights.macros;
  if (Math.abs(weightSum - 1) > 1e-9) {
    throw new Error('Objective weights must sum to 1');
  }
  const maximumMealRepeats = numberFromEnv(env, 'MAX_MEAL_REPEATS', 2, { min: 1, max: 7 });
  if (!Number.isInteger(maximumMealRepeats)) throw new Error('MAX_MEAL_REPEATS must be an integer');

  return {
    days: 7,
    slots: MEAL_SLOTS,
    calorieTolerance: numberFromEnv(env, 'CALORIE_TOLERANCE_PCT', 8, { min: 0, max: 100 }) / 100,
    minimumProteinFactor: numberFromEnv(env, 'MINIMUM_PROTEIN_FACTOR', 0.85, {
      min: 0,
      max: 2,
    }),
    maximumFatFactor: numberFromEnv(env, 'MAXIMUM_FAT_FACTOR', 1.15, {
      min: 0,
      max: 3,
    }),
    maximumMealRepeats,
    weights,
  };
}
