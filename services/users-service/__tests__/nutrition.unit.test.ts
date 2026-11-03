import { calculateNutrition, ageOn } from '../src/nutrition/calculator.ts';
const levels = ['SEDENTARY', 'LIGHT', 'MODERATE', 'ACTIVE', 'VERY_ACTIVE'] as const;
// Hand calculated: 80 kg, 180 cm, 30 years => M 1780, F 1614 kcal REE.
it.each([
  ['MALE', 0, 2136, 2136],
  ['MALE', 1, 2448, 2448],
  ['MALE', 2, 2759, 2759],
  ['MALE', 3, 3071, 3071],
  ['MALE', 4, 3382, 3382],
  ['FEMALE', 0, 1937, 1937],
  ['FEMALE', 1, 2219, 2220],
  ['FEMALE', 2, 2502, 2502],
  ['FEMALE', 3, 2784, 2785],
  ['FEMALE', 4, 3067, 3067],
] as const)('calculates %s activity index %s', (sex, index, tdee, calories) => {
  const result = calculateNutrition({
    sex,
    age: 30,
    heightCm: 180,
    weightKg: 80,
    activityLevel: levels[index],
    goal: 'MAINTENANCE',
  });
  expect(result.bmr).toBe(sex === 'MALE' ? 1780 : 1614);
  expect(result.tdee).toBe(tdee);
  expect(result.targetCalories).toBe(calories);
  expect(
    Math.abs(
      result.targetProteinG * 4 +
        result.targetCarbsG * 4 +
        result.targetFatG * 9 -
        result.targetCalories,
    ),
  ).toBeLessThanOrEqual(2);
});
it('applies all goals and the adult prototype floors', () => {
  const base = {
    sex: 'MALE' as const,
    age: 30,
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE' as const,
  };
  expect(calculateNutrition({ ...base, goal: 'WEIGHT_LOSS' }).targetCalories).toBe(2208);
  expect(calculateNutrition({ ...base, goal: 'MUSCLE_GAIN' }).targetCalories).toBe(3173);
  for (const sex of ['MALE', 'FEMALE'] as const)
    expect(
      calculateNutrition({
        ...base,
        sex,
        weightKg: 30,
        heightCm: 100,
        age: 120,
        goal: 'WEIGHT_LOSS',
      }).targetCalories,
    ).toBe(sex === 'MALE' ? 1500 : 1200);
  const high = calculateNutrition({
    ...base,
    weightKg: 300,
    goal: 'WEIGHT_LOSS',
    activityLevel: 'SEDENTARY',
  });
  expect(high.targetCalories).toBeGreaterThanOrEqual(high.bmr);
});
it('implements revised Harris Benedict for both sexes', () => {
  const base = {
    age: 30,
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE' as const,
    goal: 'MAINTENANCE' as const,
  };
  expect(calculateNutrition({ ...base, sex: 'MALE' }, 'HARRIS_BENEDICT').bmr).toBe(1854);
  expect(calculateNutrition({ ...base, sex: 'FEMALE' }, 'HARRIS_BENEDICT').bmr).toBe(1615);
});
it('calculates age around birthdays in UTC including leap days', () => {
  expect(ageOn(new Date('2000-11-02'), new Date('2026-11-01'))).toBe(25);
  expect(ageOn(new Date('2000-11-02'), new Date('2026-11-02'))).toBe(26);
  expect(ageOn(new Date('2000-11-02'), new Date('2026-12-01'))).toBe(26);
  expect(ageOn(new Date('2000-02-29'), new Date('2026-02-28'))).toBe(25);
});
it('rejects invalid and underage input or unsupported formula', () => {
  const base = {
    sex: 'MALE' as const,
    age: 30,
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE' as const,
    goal: 'MAINTENANCE' as const,
  };
  for (const change of [
    { age: 17 },
    { age: 121 },
    { weightKg: NaN },
    { weightKg: 301 },
    { weightKg: 20 },
    { heightCm: 99 },
    { heightCm: 251 },
    { heightCm: 180.5 },
    { sex: 'OTHER' },
    { activityLevel: 'NONE' },
    { goal: 'OTHER' },
  ])
    expect(() => calculateNutrition({ ...base, ...change } as typeof base)).toThrow(RangeError);
  expect(() => calculateNutrition(base, 'OTHER' as 'MIFFLIN_ST_JEOR')).toThrow(RangeError);
});
