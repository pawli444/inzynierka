import type { Prisma } from '../generated/prisma/client.ts';

export const mealRelations = {
  ingredients: { include: { ingredient: true } },
  allergens: { include: { allergen: true } },
} satisfies Prisma.MealInclude;

export type MealWithRelations = Prisma.MealGetPayload<{ include: typeof mealRelations }>;

export function serializeMeal(meal: MealWithRelations) {
  return {
    id: meal.id,
    slug: meal.slug,
    recipeKey: meal.recipeKey,
    portionLabel: meal.portionLabel,
    name: meal.name,
    description: meal.description,
    category: meal.category,
    pricePln: meal.pricePln,
    weightG: meal.weightG,
    calories: meal.calories,
    proteinG: Number(meal.proteinG),
    carbsG: Number(meal.carbsG),
    fatG: Number(meal.fatG),
    fiberG: meal.fiberG === null ? null : Number(meal.fiberG),
    imageUrl: meal.imageUrl,
    isAvailable: meal.isAvailable,
    version: meal.version,
    prepTimeMin: meal.prepTimeMin,
    dietTags: meal.dietTags,
    source: meal.source,
    sourceUrl: meal.sourceUrl,
    ingredients: meal.ingredients.map(({ amountG, ingredient }) => ({
      id: ingredient.id,
      code: ingredient.code,
      name: ingredient.name,
      amountG: Number(amountG),
    })),
    allergens: meal.allergens.map(({ allergen }) => ({
      code: allergen.code,
      name: allergen.name,
    })),
    createdAt: meal.createdAt.toISOString(),
    updatedAt: meal.updatedAt.toISOString(),
  };
}
