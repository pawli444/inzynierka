import { parse } from 'csv-parse/sync';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { createMeal } from './catalog.ts';
import { ValidationError } from '@nutriplan/common';
import { createMealSchema, slugify } from './validation.ts';

type CsvRow = Record<string, string>;

function numberField(row: CsvRow, field: string, { optional = false } = {}) {
  const raw = row[field]?.trim();
  if (!raw && optional) return undefined;
  if (!raw) throw new Error(`${field} is required`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${field} must be a number`);
  return value;
}

function list(value: string | undefined, separator = ';') {
  return (value ?? '')
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function mealInputFromCsvRow(row: CsvRow) {
  const available = row.isAvailable?.trim().toLowerCase();
  if (available && !['true', 'false', '1', '0', 'yes', 'no'].includes(available))
    throw new Error('isAvailable must be true or false');
  const ingredients = list(row.ingredients, '|').map((entry) => {
    const separator = entry.lastIndexOf(':');
    if (separator <= 0) throw new Error(`Invalid ingredient entry: ${entry}`);
    const code = entry.slice(0, separator).trim();
    const amountG = Number(entry.slice(separator + 1));
    if (!Number.isFinite(amountG)) throw new Error(`Invalid ingredient amount: ${entry}`);
    return { code, amountG };
  });

  return {
    recipeKey: row.recipeKey?.trim() || undefined,
    portionLabel: row.portionLabel?.trim() || undefined,
    slug: row.slug?.trim() || undefined,
    name: row.name?.trim(),
    description: row.description?.trim(),
    category: row.category?.trim(),
    pricePln: numberField(row, 'pricePln'),
    weightG: numberField(row, 'weightG'),
    calories: numberField(row, 'calories'),
    proteinG: numberField(row, 'proteinG'),
    carbsG: numberField(row, 'carbsG'),
    fatG: numberField(row, 'fatG'),
    fiberG: numberField(row, 'fiberG', { optional: true }),
    prepTimeMin: numberField(row, 'prepTimeMin', { optional: true }),
    imageUrl: row.imageUrl?.trim() || undefined,
    dietTags: list(row.dietTags),
    allergenCodes: list(row.allergens),
    ingredients,
    source: row.source?.trim() || undefined,
    sourceUrl: row.sourceUrl?.trim() || undefined,
    isAvailable: row.isAvailable?.trim()
      ? !['false', '0', 'no'].includes(row.isAvailable.trim().toLowerCase())
      : true,
  };
}

export interface ImportReport {
  total: number;
  imported: number;
  failed: number;
  errors: Array<{ row: number; slug?: string; message: string }>;
}

function csvRows(csv: string): CsvRow[] {
  try {
    const rows = parse(csv, {
      columns(headers: string[]) {
        const required = [
          'name',
          'description',
          'category',
          'pricePln',
          'weightG',
          'calories',
          'proteinG',
          'carbsG',
          'fatG',
          'ingredients',
        ];
        const allowed = [
          ...required,
          'slug',
          'recipeKey',
          'portionLabel',
          'fiberG',
          'prepTimeMin',
          'imageUrl',
          'dietTags',
          'allergens',
          'source',
          'sourceUrl',
          'isAvailable',
        ];
        if (
          new Set(headers).size !== headers.length ||
          headers.some((header) => !allowed.includes(header)) ||
          required.some((header) => !headers.includes(header))
        )
          throw new Error('Invalid CSV headers');
        return headers;
      },
      skip_empty_lines: true,
      trim: true,
      bom: true,
      relax_column_count: false,
    }) as CsvRow[];
    if (!rows.length || rows.length > 500) throw new Error('row count');
    return rows;
  } catch {
    throw new ValidationError('CSV: wymagane 1–500 wierszy, nagłówki i jednakowa liczba kolumn.');
  }
}

export async function previewMealsCsv(db: PrismaClient, csv: string) {
  const rows = csvRows(csv);
  const [ingredients, allergens, meals] = await Promise.all([
    db.ingredient.findMany({ select: { code: true } }),
    db.allergen.findMany({ select: { code: true } }),
    db.meal.findMany({ select: { slug: true } }),
  ]);
  const ingredientCodes = new Set(ingredients.map((item) => item.code));
  const allergenCodes = new Set(allergens.map((item) => item.code));
  const slugs = new Set(meals.map((item) => item.slug));
  const errors: ImportReport['errors'] = [];
  const items: Array<{
    row: number;
    name: string;
    category: string;
    calories: number;
    pricePln: number;
  }> = [];
  let valid = 0;
  for (const [index, row] of rows.entries()) {
    try {
      const parsed = createMealSchema.safeParse(mealInputFromCsvRow(row));
      if (!parsed.success)
        throw new Error(
          'Niepoprawne pola: ' +
            [...new Set(parsed.error.issues.map((issue) => issue.path[0]))].join(', '),
        );
      const input = parsed.data;
      if (input.ingredients.some((item) => !ingredientCodes.has(item.code)))
        throw new Error('Nieznany kod składnika.');
      if (input.allergenCodes.some((code) => !allergenCodes.has(code)))
        throw new Error('Nieznany kod alergenu.');
      const slug = input.slug ?? slugify(input.name);
      if (slugs.has(slug)) throw new Error('Taki slug już istnieje w katalogu lub pliku.');
      slugs.add(slug);
      valid++;
      if (items.length < 10)
        items.push({
          row: index + 2,
          name: input.name,
          category: input.category,
          calories: input.calories,
          pricePln: input.pricePln,
        });
    } catch (error) {
      errors.push({
        row: index + 2,
        slug: row.slug || undefined,
        message: error instanceof Error ? error.message : 'Niepoprawny wiersz.',
      });
    }
  }
  return { total: rows.length, valid, failed: errors.length, items, errors };
}

export async function importMealsCsv(db: PrismaClient, csv: string): Promise<ImportReport> {
  const rows = csvRows(csv);
  const report: ImportReport = { total: rows.length, imported: 0, failed: 0, errors: [] };

  for (const [index, row] of rows.entries()) {
    try {
      await createMeal(db, mealInputFromCsvRow(row));
      report.imported += 1;
    } catch (error) {
      report.failed += 1;
      report.errors.push({
        row: index + 2,
        slug: row.slug || undefined,
        message: error instanceof Error ? error.message : 'Unknown import error',
      });
    }
  }
  return report;
}
