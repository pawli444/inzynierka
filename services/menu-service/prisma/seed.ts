import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { parse } from 'csv-parse/sync';
import { createMenuDatabase } from '../src/database.ts';
import { mealInputFromCsvRow } from '../src/menu/importer.ts';
import { createMealSchema, parseInput } from '../src/menu/validation.ts';

const serviceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDirectory = path.resolve(serviceDirectory, '../..');
loadDotenv({ path: path.join(rootDirectory, '.env'), quiet: true });

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) throw new Error('DATABASE_URL or POSTGRES_PASSWORD is required');
  const url = new URL('postgresql://nutriplan@127.0.0.1:5432/menu');
  url.password = password;
  return url.toString();
}

const db = createMenuDatabase(databaseUrl());

function sameSet(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    [...left].sort().every((value, index) => value === [...right].sort()[index])
  );
}

function sameComposition(
  current: Array<{ ingredient: { code: string }; amountG: { toString(): string } }>,
  requested: Array<{ code: string; amountG: number }>,
) {
  if (current.length !== requested.length) return false;
  const currentAmounts = new Map(
    current.map(({ ingredient, amountG }) => [ingredient.code, Number(amountG)]),
  );
  return requested.every(
    ({ code, amountG }) => Math.abs((currentAmounts.get(code) ?? Number.NaN) - amountG) < 0.001,
  );
}

async function seed() {
  const [ingredientCsv, mealCsv] = await Promise.all([
    readFile(path.join(rootDirectory, 'data/ingredients.csv'), 'utf8'),
    readFile(path.join(rootDirectory, 'data/meals.csv'), 'utf8'),
  ]);
  const ingredientRows = parse(ingredientCsv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Array<Record<string, string>>;
  const mealRows = parse(mealCsv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Array<Record<string, string>>;

  await db.$transaction(
    ingredientRows.map((row) =>
      db.ingredient.upsert({
        where: { code: row.code },
        create: {
          code: row.code,
          name: row.name,
          caloriesPer100g: Number(row.caloriesPer100g),
          proteinPer100g: Number(row.proteinPer100g),
          carbsPer100g: Number(row.carbsPer100g),
          fatPer100g: Number(row.fatPer100g),
          fiberPer100g: Number(row.fiberPer100g),
          source: row.source,
          sourceRef: row.sourceRef || null,
        },
        update: {
          name: row.name,
          caloriesPer100g: Number(row.caloriesPer100g),
          proteinPer100g: Number(row.proteinPer100g),
          carbsPer100g: Number(row.carbsPer100g),
          fatPer100g: Number(row.fatPer100g),
          fiberPer100g: Number(row.fiberPer100g),
          source: row.source,
          sourceRef: row.sourceRef || null,
        },
      }),
    ),
  );

  const [allIngredients, allergens] = await Promise.all([
    db.ingredient.findMany({ select: { id: true, code: true } }),
    db.allergen.findMany({ select: { id: true, code: true } }),
  ]);
  const ingredientIds = new Map(allIngredients.map(({ code, id }) => [code, id]));
  const allergenIds = new Map(allergens.map(({ code, id }) => [code, id]));

  for (const row of mealRows) {
    const input = parseInput(createMealSchema, mealInputFromCsvRow(row));
    await db.$transaction(async (tx) => {
      const current = await tx.meal.findUnique({
        where: { slug: input.slug! },
        include: {
          ingredients: { include: { ingredient: { select: { code: true } } } },
          allergens: { include: { allergen: { select: { code: true } } } },
        },
      });
      const meal = await tx.meal.upsert({
        where: { slug: input.slug! },
        create: {
          slug: input.slug!,
          name: input.name,
          description: input.description,
          category: input.category,
          recipeKey: input.recipeKey,
          portionLabel: input.portionLabel,
          pricePln: input.pricePln,
          weightG: input.weightG,
          calories: input.calories,
          proteinG: input.proteinG,
          carbsG: input.carbsG,
          fatG: input.fatG,
          fiberG: input.fiberG,
          prepTimeMin: input.prepTimeMin,
          imageUrl: input.imageUrl,
          isAvailable: input.isAvailable,
          dietTags: input.dietTags,
          source: input.source,
          sourceUrl: input.sourceUrl,
        },
        update: {
          name: input.name,
          description: input.description,
          category: input.category,
          recipeKey: input.recipeKey,
          portionLabel: input.portionLabel,
          pricePln: input.pricePln,
          weightG: input.weightG,
          calories: input.calories,
          proteinG: input.proteinG,
          carbsG: input.carbsG,
          fatG: input.fatG,
          fiberG: input.fiberG,
          prepTimeMin: input.prepTimeMin,
          imageUrl: input.imageUrl,
          isAvailable: input.isAvailable,
          dietTags: input.dietTags,
          source: input.source,
          sourceUrl: input.sourceUrl,
        },
      });

      if (!current || !sameComposition(current.ingredients, input.ingredients)) {
        const missing = input.ingredients.filter(({ code }) => !ingredientIds.has(code));
        if (missing.length)
          throw new Error(
            `Unknown ingredient codes: ${missing.map(({ code }) => code).join(', ')}`,
          );
        await tx.mealIngredient.deleteMany({ where: { mealId: meal.id } });
        await tx.mealIngredient.createMany({
          data: input.ingredients.map(({ code, amountG }) => ({
            mealId: meal.id,
            ingredientId: ingredientIds.get(code)!,
            amountG,
          })),
        });
      }

      const currentAllergens = current?.allergens.map(({ allergen }) => allergen.code) ?? [];
      if (!sameSet(currentAllergens, input.allergenCodes)) {
        const missing = input.allergenCodes.filter((code) => !allergenIds.has(code));
        if (missing.length) throw new Error(`Unknown allergen codes: ${missing.join(', ')}`);
        await tx.mealAllergen.deleteMany({ where: { mealId: meal.id } });
        if (input.allergenCodes.length) {
          await tx.mealAllergen.createMany({
            data: input.allergenCodes.map((code) => ({
              mealId: meal.id,
              allergenId: allergenIds.get(code)!,
            })),
          });
        }
      }
    });
  }

  const [ingredientCount, mealCount, allergenCount] = await Promise.all([
    db.ingredient.count(),
    db.meal.count(),
    db.allergen.count(),
  ]);
  console.log(
    `Seed complete: ${ingredientCount} ingredients, ${mealCount} meals, ${allergenCount} allergens.`,
  );
}

try {
  await seed();
} finally {
  await db.$disconnect();
}
