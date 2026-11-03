import {
  ACTIVITY_FACTORS,
  type Sex,
  type NutritionGoal,
  type ActivityLevel,
} from '@nutriplan/contracts';
export type BmrFormula = 'MIFFLIN_ST_JEOR' | 'HARRIS_BENEDICT';
export function ageOn(birthDate: Date, today = new Date()): number {
  let age = today.getUTCFullYear() - birthDate.getUTCFullYear();
  if (
    today.getUTCMonth() < birthDate.getUTCMonth() ||
    (today.getUTCMonth() === birthDate.getUTCMonth() && today.getUTCDate() < birthDate.getUTCDate())
  )
    age--;
  return age;
}
export function calculateNutrition(
  input: {
    sex: Sex;
    weightKg: number;
    heightCm: number;
    age: number;
    activityLevel: ActivityLevel;
    goal: NutritionGoal;
  },
  formula: BmrFormula = 'MIFFLIN_ST_JEOR',
) {
  const { sex, weightKg: w, heightCm: h, age, activityLevel, goal } = input;
  if (
    !['MALE', 'FEMALE'].includes(sex) ||
    !Number.isFinite(w) ||
    w < 30 ||
    w > 300 ||
    !Number.isInteger(h) ||
    h < 100 ||
    h > 250 ||
    !Number.isInteger(age) ||
    age < 18 ||
    age > 120 ||
    !Object.hasOwn(ACTIVITY_FACTORS, activityLevel) ||
    !['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN'].includes(goal)
  )
    throw new RangeError('Invalid adult nutrition input');
  if (!['MIFFLIN_ST_JEOR', 'HARRIS_BENEDICT'].includes(formula))
    throw new RangeError('Unknown BMR formula');
  const rawBmr =
    formula === 'MIFFLIN_ST_JEOR'
      ? 10 * w + 6.25 * h - 5 * age + (sex === 'MALE' ? 5 : -161)
      : sex === 'MALE'
        ? 88.362 + 13.397 * w + 4.799 * h - 5.677 * age
        : 447.593 + 9.247 * w + 3.098 * h - 4.33 * age;
  const rawTdee = rawBmr * ACTIVITY_FACTORS[activityLevel];
  const factor = { WEIGHT_LOSS: 0.8, MAINTENANCE: 1, MUSCLE_GAIN: 1.15 }[goal];
  const [protein, , fat] = {
    WEIGHT_LOSS: [0.3, 0.4, 0.3],
    MAINTENANCE: [0.25, 0.45, 0.3],
    MUSCLE_GAIN: [0.3, 0.45, 0.25],
  }[goal];
  const targetCalories = Math.ceil(
    Math.max(rawTdee * factor, rawBmr, sex === 'MALE' ? 1500 : 1200),
  );
  const targetProteinG = Math.round((targetCalories * protein) / 4);
  const targetFatG = Math.round((targetCalories * fat) / 9);
  const targetCarbsG = Math.round((targetCalories - targetProteinG * 4 - targetFatG * 9) / 4);
  return {
    bmr: Math.round(rawBmr),
    tdee: Math.round(rawTdee),
    targetCalories,
    targetProteinG,
    targetCarbsG,
    targetFatG,
  };
}
