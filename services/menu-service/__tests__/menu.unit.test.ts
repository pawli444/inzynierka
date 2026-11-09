import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateMenuData } from '../../../scripts/validate-menu.ts';
import { createMealSchema, isNutritionConsistent } from '../src/menu/validation.ts';

const validMeal = {
  slug: 'test-meal',
  name: 'Test meal',
  description: 'A sufficiently long test meal description',
  category: 'LUNCH',
  pricePln: 1500,
  weightG: 250,
  calories: 200,
  proteinG: 25,
  carbsG: 25,
  fatG: 0,
  fiberG: 2,
  dietTags: ['VEGAN', 'GLUTEN_FREE'],
  allergenCodes: [],
  ingredients: [{ code: 'test-ingredient', amountG: 250 }],
};

describe('menu nutrition validation', () => {
  it('accepts nutrition within 10% of the 4/4/9 equation', () => {
    expect(isNutritionConsistent(validMeal)).toBe(true);
    expect(createMealSchema.safeParse(validMeal).success).toBe(true);
  });

  it('rejects the specified broken 200 kcal / 40 g protein / 30 g fat record', () => {
    const broken = { ...validMeal, proteinG: 40, carbsG: 0, fatG: 30 };
    expect(isNutritionConsistent(broken)).toBe(false);
    expect(createMealSchema.safeParse(broken).success).toBe(false);
  });

  it('rejects duplicate ingredient codes, diet tags, and allergens', () => {
    const result = createMealSchema.safeParse({
      ...validMeal,
      dietTags: ['VEGAN', 'VEGAN'],
      allergenCodes: ['SOY', 'SOY'],
      ingredients: [
        { code: 'tofu', amountG: 100 },
        { code: 'tofu', amountG: 50 },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe('menu dataset validator', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

  it('accepts the checked-in dataset and its five witness plans', async () => {
    const [ingredientCsv, mealCsv, witnessJson] = await Promise.all([
      readFile(path.join(root, 'data/ingredients.csv'), 'utf8'),
      readFile(path.join(root, 'data/meals.csv'), 'utf8'),
      readFile(path.join(root, 'data/witness-plans.json'), 'utf8'),
    ]);
    const result = validateMenuData({ ingredientCsv, mealCsv, witnessJson });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.report).toContain('| LUNCH | 45 |');
  });

  it('detects an artificially broken meal row', async () => {
    const [ingredientCsv, originalMealCsv, witnessJson] = await Promise.all([
      readFile(path.join(root, 'data/ingredients.csv'), 'utf8'),
      readFile(path.join(root, 'data/meals.csv'), 'utf8'),
      readFile(path.join(root, 'data/witness-plans.json'), 'utf8'),
    ]);
    const lines = originalMealCsv.trimEnd().split('\n');
    const header = lines[0].split(',');
    const first = lines[1].split(',');
    first[header.indexOf('calories')] = '200';
    first[header.indexOf('proteinG')] = '40';
    first[header.indexOf('carbsG')] = '0';
    first[header.indexOf('fatG')] = '30';
    lines[1] = first.join(',');
    const result = validateMenuData({
      ingredientCsv,
      mealCsv: `${lines.join('\n')}\n`,
      witnessJson,
    });
    expect(result.errors.some((error) => error.includes('Calories differ by more than 10%'))).toBe(
      true,
    );
  });
});
