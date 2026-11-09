import { parse } from 'csv-parse/sync';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { createMeal } from './catalog.ts';

type CsvRow = Record<string, string>;

function numberField(row: CsvRow, field: string, { optional = false } = {}) {
  const raw = row[field]?.trim();
  if (!raw && optional) return undefined;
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
  const ingredients = list(row.ingredients, '|').map((entry) => {
    const separator = entry.lastIndexOf(':');
    if (separator <= 0) throw new Error(`Invalid ingredient entry: ${entry}`);
    const code = entry.slice(0, separator).trim();
    const amountG = Number(entry.slice(separator + 1));
    if (!Number.isFinite(amountG)) throw new Error(`Invalid ingredient amount: ${entry}`);
    return { code, amountG };
  });

  return {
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

export async function importMealsCsv(db: PrismaClient, csv: string): Promise<ImportReport> {
  const rows = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
    relax_column_count: false,
  }) as CsvRow[];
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
