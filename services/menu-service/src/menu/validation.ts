import { ALLERGENS, DIET_TYPES } from '@nutriplan/contracts';
import { ValidationError } from '@nutriplan/common';
import { z } from 'zod';

export const MEAL_CATEGORIES = [
  'BREAKFAST',
  'SECOND_BREAKFAST',
  'LUNCH',
  'SNACK',
  'DINNER',
] as const;

const nutritionShape = {
  calories: z.number().int().min(50).max(1500),
  proteinG: z.number().finite().min(0).max(999.99),
  carbsG: z.number().finite().min(0).max(999.99),
  fatG: z.number().finite().min(0).max(999.99),
  fiberG: z.number().finite().min(0).max(999.99).nullable().optional(),
};

const ingredientAmountSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  amountG: z.number().finite().positive().max(10_000),
});

const httpUrl = z
  .url()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use an HTTP(S) URL without credentials');

const baseMealSchema = z.strictObject({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  recipeKey: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .nullable()
    .optional(),
  portionLabel: z.string().trim().min(1).max(40).nullable().optional(),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().min(10).max(2_000),
  category: z.enum(MEAL_CATEGORIES),
  pricePln: z.number().int().positive().max(1_000_000),
  weightG: z.number().int().positive().max(10_000),
  ...nutritionShape,
  imageUrl: httpUrl.nullable().optional(),
  prepTimeMin: z
    .number()
    .int()
    .positive()
    .max(24 * 60)
    .nullable()
    .optional(),
  dietTags: z.array(z.enum(DIET_TYPES)).max(DIET_TYPES.length).default([]),
  allergenCodes: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length).default([]),
  ingredients: z.array(ingredientAmountSchema).min(1).max(100),
  source: z.string().trim().max(200).nullable().optional(),
  sourceUrl: httpUrl.nullable().optional(),
  isAvailable: z.boolean().optional(),
});

function uniqueValues(values: string[]) {
  return new Set(values).size === values.length;
}

function addNutritionIssue(
  value: { calories: number; proteinG: number; carbsG: number; fatG: number },
  context: z.RefinementCtx,
) {
  if (!isNutritionConsistent(value)) {
    context.addIssue({
      code: 'custom',
      path: ['calories'],
      message: 'Calories differ by more than 10% from 4×protein + 4×carbs + 9×fat',
    });
  }
}

export const createMealSchema = baseMealSchema.superRefine((value, context) => {
  addNutritionIssue(value, context);
  if (!uniqueValues(value.dietTags)) {
    context.addIssue({ code: 'custom', path: ['dietTags'], message: 'Diet tags must be unique' });
  }
  if (!uniqueValues(value.allergenCodes)) {
    context.addIssue({
      code: 'custom',
      path: ['allergenCodes'],
      message: 'Allergen codes must be unique',
    });
  }
  if (!uniqueValues(value.ingredients.map(({ code }) => code))) {
    context.addIssue({
      code: 'custom',
      path: ['ingredients'],
      message: 'Each ingredient can occur only once',
    });
  }
});

export const patchMealSchema = baseMealSchema
  .omit({ ingredients: true })
  .partial()
  .extend({ ingredients: z.array(ingredientAmountSchema).min(1).max(100).optional() });

export type CreateMealInput = z.infer<typeof createMealSchema>;
export type PatchMealInput = z.infer<typeof patchMealSchema>;

export function isNutritionConsistent(value: {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}): boolean {
  const macroCalories = 4 * value.proteinG + 4 * value.carbsG + 9 * value.fatG;
  return Math.abs(macroCalories - value.calories) <= value.calories * 0.1;
}

export function assertNutrition(value: {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}): void {
  if (!Number.isInteger(value.calories) || value.calories < 50 || value.calories > 1500) {
    throw new ValidationError('Calories must be an integer between 50 and 1500');
  }
  if (
    [value.proteinG, value.carbsG, value.fatG].some((macro) => !Number.isFinite(macro) || macro < 0)
  ) {
    throw new ValidationError('Macronutrients must be non-negative finite numbers');
  }
  if (!isNutritionConsistent(value)) {
    throw new ValidationError('Calories differ by more than 10% from 4×protein + 4×carbs + 9×fat');
  }
}

export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError('Invalid meal data', z.flattenError(result.error));
  }
  return result.data;
}

export function slugify(value: string): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!slug) throw new ValidationError('Name cannot be converted to a slug');
  return slug.slice(0, 120);
}
