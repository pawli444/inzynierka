import axios from 'axios';
import { z } from 'zod';
import { ACTIVITY_FACTORS, ALLERGENS, DIET_TYPES, ageOn } from '@nutriplan/contracts';
import { api } from './http';

export const profileInputSchema = z.object({
  sex: z.enum(['MALE', 'FEMALE'], { error: 'Wybierz płeć do obliczeń.' }),
  birthDate: z.iso.date('Podaj poprawną datę urodzenia.').refine((date) => {
    const age = ageOn(new Date(date));
    return age >= 18 && age <= 120;
  }, 'Profil jest dostępny dla osób w wieku 18–120 lat.'),
  heightCm: z
    .number()
    .int('Podaj wzrost w pełnych centymetrach.')
    .min(100, 'Wzrost: 100–250 cm.')
    .max(250, 'Wzrost: 100–250 cm.'),
  weightKg: z.number().min(30, 'Waga: 30–300 kg.').max(300, 'Waga: 30–300 kg.'),
  activityLevel: z.enum(
    Object.keys(ACTIVITY_FACTORS) as [
      keyof typeof ACTIVITY_FACTORS,
      ...(keyof typeof ACTIVITY_FACTORS)[],
    ],
  ),
  goal: z.enum(['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN']),
  budget: z
    .number()
    .min(0.01, 'Budżet musi być większy od zera.')
    .max(100000, 'Maksymalny budżet to 100 000 zł.')
    .refine(
      (value) => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001,
      'Podaj kwotę z maksymalnie dwoma miejscami po przecinku.',
    ),
  allergens: z.array(z.enum(ALLERGENS)),
  diets: z.array(z.enum(DIET_TYPES)),
});
export type ProfileInput = z.infer<typeof profileInputSchema>;
export const profileSchema = z.object({
  sex: z.enum(['MALE', 'FEMALE']),
  birthDate: z.string(),
  heightCm: z.number(),
  weightKg: z.number(),
  activityLevel: profileInputSchema.shape.activityLevel,
  goal: profileInputSchema.shape.goal,
  weeklyBudgetPln: z.number().int(),
  mealsPerDay: z.literal(5),
  bmr: z.number(),
  tdee: z.number(),
  targetCalories: z.number(),
  targetProteinG: z.number(),
  targetCarbsG: z.number(),
  targetFatG: z.number(),
  restrictions: z.array(
    z.object({ type: z.enum(['ALLERGEN', 'DIET_TYPE', 'DISLIKED_INGREDIENT']), value: z.string() }),
  ),
});
export type NutritionProfile = z.infer<typeof profileSchema>;
export async function getProfile(signal?: AbortSignal) {
  try {
    return profileSchema.parse((await api.get('/users/me/profile', { signal })).data.data);
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  }
}
export async function getProfileConfig(signal?: AbortSignal) {
  return z
    .object({ bmrFormula: z.enum(['MIFFLIN_ST_JEOR', 'HARRIS_BENEDICT']) })
    .parse((await api.get('/users/me/profile/config', { signal })).data.data);
}
export async function saveProfile(input: ProfileInput, existing: boolean) {
  const { sex, birthDate, heightCm, weightKg, activityLevel, goal, budget } = input;
  const values = { sex, birthDate, heightCm, weightKg, activityLevel, goal };
  const response = await api[existing ? 'patch' : 'post']('/users/me/profile', {
    ...values,
    mealsPerDay: 5,
    weeklyBudgetPln: Math.round(budget * 100),
  });
  return profileSchema.parse(response.data.data);
}
export async function saveRestrictions(
  input: ProfileInput,
  preserved: NutritionProfile['restrictions'],
) {
  return profileSchema.parse(
    (
      await api.put('/users/me/restrictions', {
        restrictions: [
          ...preserved.filter((value) => value.type === 'DISLIKED_INGREDIENT'),
          ...input.allergens.map((value) => ({ type: 'ALLERGEN', value })),
          ...input.diets.map((value) => ({ type: 'DIET_TYPE', value })),
        ],
      })
    ).data.data,
  );
}
