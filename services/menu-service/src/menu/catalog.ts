import { NotFoundError, ValidationError } from '@nutriplan/common';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { mealRelations, serializeMeal } from './serializer.ts';
import {
  assertNutrition,
  createMealSchema,
  parseInput,
  patchMealSchema,
  slugify,
  type CreateMealInput,
} from './validation.ts';

function nutritionOf(meal: {
  calories: number;
  proteinG: { toString(): string } | number;
  carbsG: { toString(): string } | number;
  fatG: { toString(): string } | number;
}) {
  return {
    calories: meal.calories,
    proteinG: Number(meal.proteinG),
    carbsG: Number(meal.carbsG),
    fatG: Number(meal.fatG),
  };
}

async function resolveRelations(
  tx: Prisma.TransactionClient,
  input: Pick<CreateMealInput, 'ingredients' | 'allergenCodes'>,
) {
  const [ingredients, allergens] = await Promise.all([
    tx.ingredient.findMany({ where: { code: { in: input.ingredients.map(({ code }) => code) } } }),
    tx.allergen.findMany({ where: { code: { in: input.allergenCodes } } }),
  ]);
  if (ingredients.length !== input.ingredients.length) {
    const found = new Set(ingredients.map(({ code }) => code));
    throw new ValidationError('Unknown ingredient codes', {
      codes: input.ingredients.map(({ code }) => code).filter((code) => !found.has(code)),
    });
  }
  if (allergens.length !== input.allergenCodes.length) {
    const found = new Set(allergens.map(({ code }) => code));
    throw new ValidationError('Unknown allergen codes', {
      codes: input.allergenCodes.filter((code) => !found.has(code)),
    });
  }
  return {
    ingredientByCode: new Map(ingredients.map((ingredient) => [ingredient.code, ingredient])),
    allergenByCode: new Map(allergens.map((allergen) => [allergen.code, allergen])),
  };
}

export async function createMeal(db: PrismaClient, raw: unknown) {
  const input = parseInput(createMealSchema, raw);
  return db.$transaction(async (tx) => {
    const relations = await resolveRelations(tx, input);
    const meal = await tx.meal.create({
      data: {
        recipeKey: input.recipeKey,
        portionLabel: input.portionLabel,
        slug: input.slug ?? slugify(input.name),
        name: input.name,
        description: input.description,
        category: input.category,
        pricePln: input.pricePln,
        weightG: input.weightG,
        calories: input.calories,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        fiberG: input.fiberG,
        imageUrl: input.imageUrl,
        isAvailable: input.isAvailable,
        prepTimeMin: input.prepTimeMin,
        dietTags: input.dietTags,
        source: input.source,
        sourceUrl: input.sourceUrl,
        ingredients: {
          create: input.ingredients.map(({ code, amountG }) => ({
            amountG,
            ingredientId: relations.ingredientByCode.get(code)!.id,
          })),
        },
        allergens: {
          create: input.allergenCodes.map((code) => ({
            allergenId: relations.allergenByCode.get(code)!.id,
          })),
        },
      },
    });
    const persisted = await tx.meal.findUniqueOrThrow({
      where: { id: meal.id },
      include: mealRelations,
    });
    assertNutrition(nutritionOf(persisted));
    return serializeMeal(persisted);
  });
}

export async function updateMeal(db: PrismaClient, id: string, raw: unknown) {
  const patch = parseInput(patchMealSchema, raw);
  if (Object.keys(patch).length === 0) throw new ValidationError('At least one field is required');

  return db.$transaction(async (tx) => {
    const current = await tx.meal.findUnique({ where: { id }, include: mealRelations });
    if (!current) throw new NotFoundError('Meal not found');

    const nutrition = {
      calories: patch.calories ?? current.calories,
      proteinG: patch.proteinG ?? Number(current.proteinG),
      carbsG: patch.carbsG ?? Number(current.carbsG),
      fatG: patch.fatG ?? Number(current.fatG),
    };
    assertNutrition(nutrition);

    const allergenCodes =
      patch.allergenCodes ?? current.allergens.map(({ allergen }) => allergen.code);
    const ingredients =
      patch.ingredients ??
      current.ingredients.map(({ ingredient, amountG }) => ({
        code: ingredient.code,
        amountG: Number(amountG),
      }));
    const relations = await resolveRelations(tx, { allergenCodes, ingredients } as CreateMealInput);

    await tx.meal.update({
      where: { id },
      data: {
        recipeKey: patch.recipeKey,
        portionLabel: patch.portionLabel,
        slug: patch.slug,
        name: patch.name,
        description: patch.description,
        category: patch.category,
        pricePln: patch.pricePln,
        weightG: patch.weightG,
        calories: patch.calories,
        proteinG: patch.proteinG,
        carbsG: patch.carbsG,
        fatG: patch.fatG,
        fiberG: patch.fiberG,
        imageUrl: patch.imageUrl,
        isAvailable: patch.isAvailable,
        prepTimeMin: patch.prepTimeMin,
        dietTags: patch.dietTags,
        source: patch.source,
        sourceUrl: patch.sourceUrl,
        ...(patch.ingredients
          ? {
              ingredients: {
                deleteMany: {},
                create: patch.ingredients.map(({ code, amountG }) => ({
                  amountG,
                  ingredientId: relations.ingredientByCode.get(code)!.id,
                })),
              },
            }
          : {}),
        ...(patch.allergenCodes
          ? {
              allergens: {
                deleteMany: {},
                create: patch.allergenCodes.map((code) => ({
                  allergenId: relations.allergenByCode.get(code)!.id,
                })),
              },
            }
          : {}),
      },
    });

    const persisted = await tx.meal.findUniqueOrThrow({ where: { id }, include: mealRelations });
    assertNutrition(nutritionOf(persisted));
    return serializeMeal(persisted);
  });
}

export async function setMealAvailability(db: PrismaClient, id: string, isAvailable: boolean) {
  const exists = await db.meal.findUnique({ where: { id }, select: { id: true } });
  if (!exists) throw new NotFoundError('Meal not found');
  const meal = await db.meal.update({
    where: { id },
    data: { isAvailable },
    include: mealRelations,
  });
  return serializeMeal(meal);
}

export async function softDeleteMeal(db: PrismaClient, id: string) {
  return setMealAvailability(db, id, false);
}
