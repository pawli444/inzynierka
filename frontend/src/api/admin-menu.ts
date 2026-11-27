import { z } from 'zod';
import { ALLERGENS, DIET_TYPES, orderMealSlots } from '@nutriplan/contracts';
import { api } from './http';
import { mealSchema } from './meals';
export const adminMealSchema = mealSchema.extend({
  slug: z.string(),
  isAvailable: z.boolean(),
  prepTimeMin: z.number().nullable(),
  source: z.string().nullable(),
  sourceUrl: z.string().nullable(),
});
export type AdminMeal = z.infer<typeof adminMealSchema>;
const ingredientSchema = z.object({
  code: z.string(),
  name: z.string(),
  caloriesPer100g: z.number(),
  proteinPer100g: z.number(),
  carbsPer100g: z.number(),
  fatPer100g: z.number(),
  fiberPer100g: z.number(),
});
export type Ingredient = z.infer<typeof ingredientSchema>;
export const mealInputSchema = z
  .object({
    slug: z
      .string()
      .min(2)
      .max(120)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().min(10).max(2000),
    category: z.enum(orderMealSlots),
    pricePln: z.number().int().min(1).max(1000000),
    weightG: z.number().int().min(1).max(10000),
    calories: z.number().int().min(50).max(1500),
    proteinG: z.number().min(0).max(999.99),
    carbsG: z.number().min(0).max(999.99),
    fatG: z.number().min(0).max(999.99),
    fiberG: z.number().min(0).max(999.99),
    ingredients: z
      .array(z.object({ code: z.string().min(1), amountG: z.number().positive().max(10000) }))
      .min(1)
      .max(100),
    allergenCodes: z.array(z.enum(ALLERGENS)),
    dietTags: z.array(z.enum(DIET_TYPES)),
    imageUrl: z.url().max(2000).nullable(),
    source: z.string().max(200).nullable(),
    sourceUrl: z.url().max(2000).nullable(),
    prepTimeMin: z.number().int().min(1).max(1440).nullable(),
    isAvailable: z.boolean(),
  })
  .refine(
    (v) => Math.abs(4 * v.proteinG + 4 * v.carbsG + 9 * v.fatG - v.calories) <= v.calories * 0.1,
    {
      path: ['calories'],
      message: 'Makro nie zgadza się z kaloriami składników (tolerancja 10%).',
    },
  )
  .refine((v) => new Set(v.ingredients.map((i) => i.code)).size === v.ingredients.length, {
    path: ['ingredients'],
    message: 'Każdy składnik może wystąpić raz.',
  });
export type MealInput = z.infer<typeof mealInputSchema>;
export function ingredientTotals(
  items: { code: string; amountG: number }[],
  dictionary: Ingredient[],
) {
  const sums = { weightG: 0, calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 };
  for (const item of items) {
    const ingredient = dictionary.find((i) => i.code === item.code);
    if (!ingredient) continue;
    sums.weightG += item.amountG;
    sums.calories += (ingredient.caloriesPer100g * item.amountG) / 100;
    sums.proteinG += (ingredient.proteinPer100g * item.amountG) / 100;
    sums.carbsG += (ingredient.carbsPer100g * item.amountG) / 100;
    sums.fatG += (ingredient.fatPer100g * item.amountG) / 100;
    sums.fiberG += (ingredient.fiberPer100g * item.amountG) / 100;
  }
  return {
    weightG: Math.max(1, Math.round(sums.weightG)),
    calories: Math.round(sums.calories),
    proteinG: +sums.proteinG.toFixed(2),
    carbsG: +sums.carbsG.toFixed(2),
    fatG: +sums.fatG.toFixed(2),
    fiberG: +sums.fiberG.toFixed(2),
  };
}
export async function getAdminMeals(
  input: { page: number; q?: string; available?: string },
  signal?: AbortSignal,
) {
  return z
    .object({
      data: z.array(adminMealSchema),
      meta: z.object({ page: z.number(), total: z.number(), totalPages: z.number() }),
    })
    .parse((await api.get('/admin/meals', { params: { ...input, limit: 20 }, signal })).data);
}
export async function getMenuDictionaries(signal?: AbortSignal) {
  return z
    .object({
      ingredients: z.array(ingredientSchema),
      allergens: z.array(z.object({ code: z.enum(ALLERGENS), name: z.string() })),
    })
    .parse((await api.get('/admin/meals/dictionaries', { signal })).data.data);
}
export async function saveAdminMeal(input: { id?: string; meal: MealInput }) {
  const response = input.id
    ? await api.patch(`/admin/meals/${input.id}`, input.meal)
    : await api.post('/admin/meals', input.meal);
  return adminMealSchema.parse(response.data.data);
}
export async function deleteAdminMeal(id: string) {
  await api.delete(`/admin/meals/${id}`);
}
const errorRows = z.array(
  z.object({ row: z.number(), slug: z.string().optional(), message: z.string() }),
);
export async function previewMenuCsv(csv: string) {
  return z
    .object({
      total: z.number(),
      valid: z.number(),
      failed: z.number(),
      errors: errorRows,
      items: z.array(
        z.object({
          row: z.number(),
          name: z.string(),
          category: z.string(),
          calories: z.number(),
          pricePln: z.number(),
        }),
      ),
    })
    .parse((await api.post('/admin/meals/import/preview', { csv })).data);
}
export async function importMenuCsv(csv: string) {
  return z
    .object({ total: z.number(), imported: z.number(), failed: z.number(), errors: errorRows })
    .parse((await api.post('/admin/meals/import', { csv })).data);
}

export async function bulkMealAvailability(input: { ids: string[]; isAvailable: boolean }) {
  return z
    .object({ updated: z.int().nonnegative() })
    .parse((await api.patch('/admin/meals/availability', input)).data);
}
