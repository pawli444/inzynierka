import { z } from 'zod';
import { orderMealSlots, DIET_TYPES, MAX_FAVORITE_MEALS } from '@nutriplan/contracts';
import { api } from './http';
export const categoryLabels: Record<(typeof orderMealSlots)[number], string> = {
  BREAKFAST: 'Śniadanie',
  SECOND_BREAKFAST: 'Drugie śniadanie',
  LUNCH: 'Obiad',
  SNACK: 'Podwieczorek',
  DINNER: 'Kolacja',
};
export const dietLabels: Record<(typeof DIET_TYPES)[number], string> = {
  VEGETARIAN: 'Wegetariańska',
  VEGAN: 'Wegańska',
  GLUTEN_FREE: 'Bez glutenu',
  LACTOSE_FREE: 'Bez laktozy',
  KETO: 'Ketogeniczna',
};
export const mealSchema = z.object({
  id: z.uuid(),
  recipeKey: z.string().nullable().optional(),
  portionLabel: z.string().nullable().optional(),
  name: z.string(),
  description: z.string(),
  category: z.enum(orderMealSlots),
  imageUrl: z.string().nullable(),
  calories: z.number(),
  pricePln: z.number().int(),
  weightG: z.number(),
  proteinG: z.number(),
  carbsG: z.number(),
  fatG: z.number(),
  fiberG: z.number().nullable(),
  dietTags: z.array(z.string()),
  allergens: z.array(z.object({ code: z.string(), name: z.string() })),
  ingredients: z.array(z.object({ code: z.string(), name: z.string(), amountG: z.number() })),
});
export type Meal = z.infer<typeof mealSchema>;
export const mealFiltersSchema = z.object({
  q: z.string().trim().min(2).max(100).optional(),
  category: z.enum(orderMealSlots).optional(),
  maxCalories: z.coerce.number().int().min(50).max(1500).optional(),
  minProtein: z.coerce.number().min(0).max(999.99).optional(),
  maxPrice: z.coerce.number().int().min(1).max(1000000).optional(),
  dietTags: z.enum(DIET_TYPES).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export type MealFilters = z.infer<typeof mealFiltersSchema>;
export async function getMeals(filters: MealFilters, signal?: AbortSignal) {
  return z
    .object({
      data: z.array(mealSchema),
      meta: z.object({ page: z.number(), total: z.number(), totalPages: z.number() }),
    })
    .parse((await api.get('/meals', { params: { ...filters, limit: 12 }, signal })).data);
}
export async function getRecipes(filters: MealFilters, signal?: AbortSignal) {
  return z
    .object({
      data: z.array(z.object({ key: z.string(), portions: z.array(mealSchema).nonempty() })),
      meta: z.object({ page: z.number(), total: z.number(), totalPages: z.number() }),
    })
    .parse(
      (await api.get('/meals', { params: { ...filters, limit: 12, groupBy: 'recipe' }, signal }))
        .data,
    );
}
export async function getMeal(id: string, signal?: AbortSignal) {
  return mealSchema.parse(
    (await api.get(`/meals/${encodeURIComponent(id)}`, { signal })).data.data,
  );
}

const favoritesSchema = z.array(z.uuid()).max(MAX_FAVORITE_MEALS);
export async function getFavoriteMealIds(signal?: AbortSignal) {
  return favoritesSchema.parse((await api.get('/users/me/favorite-meals', { signal })).data.data);
}

export async function saveFavoriteMeal(input: { mealId: string; favorite: boolean }) {
  return favoritesSchema.parse((await api.put('/users/me/favorite-meals', input)).data.data);
}
export const pln = (value: number) =>
  new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' }).format(value / 100);
export function mealConflicts(meal: Meal, restrictions: { type: string; value: string }[]) {
  return {
    allergens: meal.allergens.filter((allergen) =>
      restrictions.some((rule) => rule.type === 'ALLERGEN' && rule.value === allergen.code),
    ),
    diets: restrictions.filter(
      (rule) => rule.type === 'DIET_TYPE' && !meal.dietTags.includes(rule.value),
    ),
    ingredients: meal.ingredients.filter((ingredient) =>
      restrictions.some(
        (rule) => rule.type === 'DISLIKED_INGREDIENT' && rule.value === ingredient.code,
      ),
    ),
  };
}
