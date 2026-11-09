import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { ALLERGENS, DIET_TYPES } from '@nutriplan/contracts';
import { mealInputFromCsvRow } from '../services/menu-service/src/menu/importer.ts';
import {
  createMealSchema,
  isNutritionConsistent,
  MEAL_CATEGORIES,
} from '../services/menu-service/src/menu/validation.ts';

type CsvRow = Record<string, string>;

interface ValidationResult {
  errors: string[];
  warnings: string[];
  report: string;
}

interface ParsedMeal {
  slug: string;
  name: string;
  category: string;
  pricePln: number;
  weightG: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  fiberG: number;
  dietTags: string[];
  allergenCodes: string[];
  ingredients: Array<{ code: string; amountG: number }>;
  source?: string | null;
}

interface WitnessPlan {
  name?: string;
  targetCalories: number;
  targetProteinG: number;
  targetFatG: number;
  weeklyBudgetPln: number;
  requiredDietTags?: string[];
  excludedAllergens?: string[];
  days?: Array<{ day: number; mealSlugs?: string[] }>;
}

interface WitnessFile {
  plans?: WitnessPlan[];
  infeasibleBudgetProof?: {
    mealsRequired: number;
    minimumMealPrice: number;
    lowerBoundPln: number;
    exampleBudgetPln: number;
  };
}

function standardDeviation(values: number[]) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

function duplicates(values: string[]) {
  const seen = new Set<string>();
  return [
    ...new Set(values.filter((value) => (seen.has(value) ? true : (seen.add(value), false)))),
  ];
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function validateMenuData({
  ingredientCsv,
  mealCsv,
  witnessJson,
}: {
  ingredientCsv: string;
  mealCsv: string;
  witnessJson: string;
}): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let ingredientRows: CsvRow[] = [];
  let mealRows: CsvRow[] = [];
  let witnesses: WitnessFile = {};
  try {
    ingredientRows = parse(ingredientCsv, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
    });
    mealRows = parse(mealCsv, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
    });
    witnesses = JSON.parse(witnessJson) as WitnessFile;
  } catch (error) {
    return {
      errors: [
        `Files cannot be parsed: ${error instanceof Error ? error.message : 'unknown error'}`,
      ],
      warnings,
      report: '',
    };
  }

  if (ingredientRows.length < 190)
    errors.push(`Expected about 200 ingredients, got ${ingredientRows.length}`);
  if (mealRows.length < 160) errors.push(`Expected at least 160 meals, got ${mealRows.length}`);
  for (const code of duplicates(ingredientRows.map(({ code }) => code))) {
    errors.push(`Duplicate ingredient code: ${code}`);
  }

  const ingredients = new Map(
    ingredientRows.map((row, index) => {
      const numeric = {
        calories: Number(row.caloriesPer100g),
        protein: Number(row.proteinPer100g),
        carbs: Number(row.carbsPer100g),
        fat: Number(row.fatPer100g),
        fiber: Number(row.fiberPer100g),
      };
      if (!row.code || !row.name)
        errors.push(`Ingredient row ${index + 2}: code and name are required`);
      if (Object.values(numeric).some((value) => !Number.isFinite(value) || value < 0)) {
        errors.push(`Ingredient ${row.code || index + 2}: invalid nutrient value`);
      }
      if (!row.source) errors.push(`Ingredient ${row.code || index + 2}: missing source`);
      if (
        !isNutritionConsistent({
          calories: numeric.calories,
          proteinG: numeric.protein,
          carbsG: numeric.carbs,
          fatG: numeric.fat,
        })
      ) {
        errors.push(`Ingredient ${row.code}: calories are inconsistent with macros`);
      }
      return [row.code, numeric] as const;
    }),
  );

  const meals: ParsedMeal[] = [];
  for (const [index, row] of mealRows.entries()) {
    const result = createMealSchema.safeParse(mealInputFromCsvRow(row));
    if (!result.success) {
      errors.push(
        `Meal row ${index + 2} (${row.slug || 'no slug'}): ${result.error.issues.map(({ path: issuePath, message }) => `${issuePath.join('.')}: ${message}`).join('; ')}`,
      );
      continue;
    }
    const meal = result.data as ParsedMeal;
    meals.push(meal);
    if (!meal.source) errors.push(`Meal ${meal.slug}: missing source`);

    const missing = meal.ingredients.filter(({ code }) => !ingredients.has(code));
    if (missing.length) {
      errors.push(
        `Meal ${meal.slug}: unknown ingredients ${missing.map(({ code }) => code).join(', ')}`,
      );
      continue;
    }
    const calculated = meal.ingredients.reduce(
      (total, { code, amountG }) => {
        const ingredient = ingredients.get(code)!;
        total.weightG += amountG;
        total.calories += (ingredient.calories * amountG) / 100;
        total.proteinG += (ingredient.protein * amountG) / 100;
        total.carbsG += (ingredient.carbs * amountG) / 100;
        total.fatG += (ingredient.fat * amountG) / 100;
        total.fiberG += (ingredient.fiber * amountG) / 100;
        return total;
      },
      { weightG: 0, calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 },
    );
    const mismatch =
      Math.abs(Math.round(calculated.weightG) - meal.weightG) > 0 ||
      Math.abs(Math.round(calculated.calories) - meal.calories) > 0 ||
      Math.abs(round2(calculated.proteinG) - meal.proteinG) > 0.01 ||
      Math.abs(round2(calculated.carbsG) - meal.carbsG) > 0.01 ||
      Math.abs(round2(calculated.fatG) - meal.fatG) > 0.01 ||
      Math.abs(round2(calculated.fiberG) - meal.fiberG) > 0.01;
    if (mismatch) errors.push(`Meal ${meal.slug}: declared nutrition differs from composition`);
  }

  for (const slug of duplicates(meals.map(({ slug }) => slug)))
    errors.push(`Duplicate meal slug: ${slug}`);

  const expectedCounts: Record<string, number> = {
    BREAKFAST: 25,
    SECOND_BREAKFAST: 25,
    LUNCH: 40,
    SNACK: 30,
    DINNER: 40,
  };
  const table: string[] = [
    '| Kategoria | Liczba | Min kcal | Max kcal | Średnia kcal | Odch. std. |',
    '|---|---:|---:|---:|---:|---:|',
  ];
  for (const category of MEAL_CATEGORIES) {
    const values = meals
      .filter((meal) => meal.category === category)
      .map(({ calories }) => calories);
    if (values.length < expectedCounts[category]) {
      errors.push(
        `${category}: expected at least ${expectedCounts[category]} meals, got ${values.length}`,
      );
    }
    if (!values.length) {
      table.push(`| ${category} | 0 | – | – | – | – |`);
      continue;
    }
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const std = standardDeviation(values);
    if (std < 100) {
      warnings.push(`${category}: calorie standard deviation is ${std.toFixed(1)}, below 100 kcal`);
    }
    table.push(
      `| ${category} | ${values.length} | ${Math.min(...values)} | ${Math.max(...values)} | ${mean.toFixed(1)} | ${std.toFixed(1)} |`,
    );
  }

  const tagThresholds: Record<string, number> = { VEGETARIAN: 30, VEGAN: 15, GLUTEN_FREE: 40 };
  for (const [tag, minimum] of Object.entries(tagThresholds)) {
    const tagged = meals.filter(({ dietTags }) => dietTags.includes(tag));
    if (tagged.length < minimum)
      errors.push(`${tag}: expected at least ${minimum}, got ${tagged.length}`);
  }
  for (const tag of DIET_TYPES) {
    const categories = new Set(
      meals.filter(({ dietTags }) => dietTags.includes(tag)).map(({ category }) => category),
    );
    if (categories.size !== MEAL_CATEGORIES.length) {
      errors.push(`${tag}: does not cover all meal categories`);
    }
  }
  const allergenCoverage =
    meals.filter(({ allergenCodes }) => allergenCodes.length > 0).length / meals.length;
  if (allergenCoverage < 0.4)
    errors.push(`Allergen coverage ${(allergenCoverage * 100).toFixed(1)}% is below 40%`);
  const vegetarianLunches = meals.filter(
    ({ category, dietTags }) => category === 'LUNCH' && dietTags.includes('VEGETARIAN'),
  ).length;
  if (vegetarianLunches < 20)
    errors.push(`Expected 20 vegetarian lunches, got ${vegetarianLunches}`);
  if (meals.some(({ pricePln }) => pricePln < 800 || pricePln > 3500)) {
    errors.push('Meal prices must stay between 800 and 3500 groszy');
  }
  const knownAllergens = new Set<string>(ALLERGENS);
  const knownTags = new Set<string>(DIET_TYPES);
  for (const meal of meals) {
    for (const code of meal.allergenCodes)
      if (!knownAllergens.has(code)) errors.push(`${meal.slug}: invalid allergen ${code}`);
    for (const tag of meal.dietTags)
      if (!knownTags.has(tag)) errors.push(`${meal.slug}: invalid diet tag ${tag}`);
  }

  const mealsBySlug = new Map(meals.map((meal) => [meal.slug, meal]));
  const plans = Array.isArray(witnesses?.plans) ? witnesses.plans : [];
  if (plans.length !== 5) errors.push(`Expected five witness plans, got ${plans.length}`);
  for (const plan of plans) {
    if (!Array.isArray(plan.days) || plan.days.length !== 7) {
      errors.push(`Witness ${plan.name ?? 'unknown'} must have seven days`);
      continue;
    }
    const uses = new Map<string, number>();
    let totalCost = 0;
    for (const day of plan.days) {
      const selected = (day.mealSlugs ?? []).map((slug: string) => mealsBySlug.get(slug));
      if (selected.length !== 5 || selected.some((meal: ParsedMeal | undefined) => !meal)) {
        errors.push(`Witness ${plan.name}, day ${day.day}: must reference five existing meals`);
        continue;
      }
      const valid = selected as ParsedMeal[];
      if (new Set(valid.map(({ category }) => category)).size !== 5) {
        errors.push(`Witness ${plan.name}, day ${day.day}: C1 category/slot violation`);
      }
      if (new Set(valid.map(({ slug }) => slug)).size !== valid.length) {
        errors.push(`Witness ${plan.name}, day ${day.day}: C8 duplicate meal`);
      }
      for (const meal of valid) {
        uses.set(meal.slug, (uses.get(meal.slug) ?? 0) + 1);
        if ((plan.requiredDietTags ?? []).some((tag: string) => !meal.dietTags.includes(tag))) {
          errors.push(`Witness ${plan.name}: meal ${meal.slug} misses a required diet tag`);
        }
        if (
          (plan.excludedAllergens ?? []).some((code: string) => meal.allergenCodes.includes(code))
        ) {
          errors.push(`Witness ${plan.name}: C6 allergen violation in ${meal.slug}`);
        }
      }
      const calories = valid.reduce((sum, meal) => sum + meal.calories, 0);
      const protein = valid.reduce((sum, meal) => sum + meal.proteinG, 0);
      const fat = valid.reduce((sum, meal) => sum + meal.fatG, 0);
      const cost = valid.reduce((sum, meal) => sum + meal.pricePln, 0);
      totalCost += cost;
      if (calories < plan.targetCalories * 0.92 || calories > plan.targetCalories * 1.08) {
        errors.push(`Witness ${plan.name}, day ${day.day}: C3 calorie corridor violation`);
      }
      if (protein < plan.targetProteinG * 0.85)
        errors.push(`Witness ${plan.name}, day ${day.day}: C4 protein violation`);
      if (fat > plan.targetFatG * 1.15)
        errors.push(`Witness ${plan.name}, day ${day.day}: C5 fat violation`);
    }
    for (const [slug, count] of uses)
      if (count > 2) errors.push(`Witness ${plan.name}: C7 ${slug} used ${count} times`);
    if (totalCost > plan.weeklyBudgetPln)
      errors.push(`Witness ${plan.name}: C9 weekly budget violation`);
  }

  const minimumPrice = Math.min(...meals.map(({ pricePln }) => pricePln));
  const proof = witnesses?.infeasibleBudgetProof;
  if (
    !proof ||
    proof.mealsRequired !== 35 ||
    proof.minimumMealPrice !== minimumPrice ||
    proof.lowerBoundPln !== 35 * minimumPrice ||
    proof.exampleBudgetPln >= proof.lowerBoundPln
  ) {
    errors.push('Invalid lower-bound proof for the intentionally infeasible budget');
  }

  const report = [
    '# Raport jakości danych menu',
    '',
    ...table,
    '',
    `- Składniki: ${ingredientRows.length}`,
    `- Posiłki: ${meals.length}`,
    `- Posiłki z alergenami: ${(allergenCoverage * 100).toFixed(1)}%`,
    `- Lunche wegetariańskie: ${vegetarianLunches}`,
    `- Poprawne plany-świadkowie: ${plans.length}`,
    `- Błędy: ${errors.length}`,
    `- Ostrzeżenia: ${warnings.length}`,
  ].join('\n');
  return { errors, warnings, report };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const [ingredientCsv, mealCsv, witnessJson] = await Promise.all([
    readFile(path.join(root, 'data/ingredients.csv'), 'utf8'),
    readFile(path.join(root, 'data/meals.csv'), 'utf8'),
    readFile(path.join(root, 'data/witness-plans.json'), 'utf8'),
  ]);
  const result = validateMenuData({ ingredientCsv, mealCsv, witnessJson });
  console.log(result.report);
  for (const warning of result.warnings) console.warn(`WARN: ${warning}`);
  for (const error of result.errors) console.error(`ERROR: ${error}`);
  if (result.errors.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
