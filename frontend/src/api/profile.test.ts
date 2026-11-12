import { expect, it, vi } from 'vitest';
import { saveProfile, saveRestrictions } from './profile';
import { api } from './http';
vi.mock('./http', () => ({ api: { post: vi.fn(), patch: vi.fn(), put: vi.fn() } }));
const input = {
  sex: 'MALE' as const,
  birthDate: '1990-01-01',
  heightCm: 180,
  weightKg: 80,
  activityLevel: 'MODERATE' as const,
  goal: 'MAINTENANCE' as const,
  budget: 700.99,
  allergens: ['MILK' as const],
  diets: ['VEGAN' as const],
};
const profile = {
  ...input,
  weeklyBudgetPln: 70099,
  mealsPerDay: 5,
  bmr: 1800,
  tdee: 2790,
  targetCalories: 2790,
  targetProteinG: 174,
  targetCarbsG: 314,
  targetFatG: 93,
  restrictions: [],
};
it('submits money in grosze with exactly five meals and keeps restrictions out of the profile write', async () => {
  vi.mocked(api.post).mockResolvedValue({ data: { data: profile } });
  vi.mocked(api.patch).mockResolvedValue({ data: { data: profile } });
  await saveProfile(input, false);
  await saveProfile(input, true);
  const body = {
    sex: 'MALE',
    birthDate: '1990-01-01',
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE',
    goal: 'MAINTENANCE',
    mealsPerDay: 5,
    weeklyBudgetPln: 70099,
  };
  expect(api.post).toHaveBeenCalledWith('/users/me/profile', body);
  expect(api.patch).toHaveBeenCalledWith('/users/me/profile', body);
});
it('replaces selected allergens and diets while preserving disliked ingredient codes', async () => {
  vi.mocked(api.put).mockResolvedValue({ data: { data: profile } });
  await saveRestrictions(input, [
    { type: 'DISLIKED_INGREDIENT', value: 'cebula' },
    { type: 'ALLERGEN', value: 'EGGS' },
  ]);
  expect(api.put).toHaveBeenCalledWith('/users/me/restrictions', {
    restrictions: [
      { type: 'DISLIKED_INGREDIENT', value: 'cebula' },
      { type: 'ALLERGEN', value: 'MILK' },
      { type: 'DIET_TYPE', value: 'VEGAN' },
    ],
  });
});
