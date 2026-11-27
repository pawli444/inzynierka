import {
  DEFAULT_OPTIMIZER_RULES,
  InsufficientMealPoolError,
  assertMealPoolReady,
  cosineSimilarity,
  createFeatureContext,
  getCachedPreferenceVector,
  hardFilterMeals,
  mealFeatureVector,
  preferenceFeatureVector,
  selectMealPool,
  type CandidateMeal,
  type MealCategory,
  type OptimizationProfile,
} from '../src/index.ts';

const profile: OptimizationProfile = {
  targetCalories: 2200,
  targetProteinG: 120,
  targetCarbsG: 270,
  targetFatG: 70,
  weeklyBudgetPln: 70_000,
  excludedAllergens: [],
};

function meal(category: MealCategory, index: number): CandidateMeal {
  return {
    id: `${category.toLowerCase()}-${String(index).padStart(3, '0')}`,
    name: `${category} meal ${index}`,
    category,
    pricePln: 800 + ((index * 137) % 2700),
    calories: 150 + index * 12,
    proteinG: 8 + ((index * 7) % 45),
    carbsG: 15 + ((index * 11) % 90),
    fatG: 4 + ((index * 3) % 30),
    allergenCodes: index % 7 === 0 ? ['MILK'] : [],
    dietTags: index % 2 === 0 ? ['VEGAN', 'VEGETARIAN', 'GLUTEN_FREE'] : [],
    ingredientCodes: [`ingredient-${index % 13}`],
    isAvailable: index % 17 !== 0,
  };
}

function largePool(perCategory = 60) {
  return DEFAULT_OPTIMIZER_RULES.slots.flatMap((category) =>
    Array.from({ length: perCategory }, (_, index) => meal(category, index + 1)),
  );
}

describe('hard meal filtering', () => {
  it('applies availability, allergen, diet, and disliked ingredient rules before ranking', () => {
    const filtered = hardFilterMeals(largePool(), {
      ...profile,
      excludedAllergens: ['MILK'],
      requiredDietTags: ['VEGAN'],
      dislikedIngredientCodes: ['ingredient-4'],
    });
    expect(filtered.length).toBeGreaterThan(0);
    for (const candidate of filtered) {
      expect(candidate.isAvailable).not.toBe(false);
      expect(candidate.allergenCodes).not.toContain('MILK');
      expect(candidate.dietTags).toContain('VEGAN');
      expect(candidate.ingredientCodes).not.toContain('ingredient-4');
    }
  });

  it('has zero allergen false negatives for 500 deterministic combinations', () => {
    const allergens = ['MILK', 'GLUTEN', 'NUTS', 'SOY', 'EGGS', 'FISH'];
    const pool = largePool().map((candidate, index) => ({
      ...candidate,
      allergenCodes: allergens.filter((_, allergenIndex) =>
        Boolean((index + allergenIndex * 3) % (allergenIndex + 2) === 0),
      ),
    }));
    for (let index = 0; index < 500; index += 1) {
      const excluded = allergens.filter((_, allergenIndex) => (index >> allergenIndex) & 1);
      const filtered = hardFilterMeals(pool, { ...profile, excludedAllergens: excluded });
      expect(
        filtered.some((candidate) =>
          candidate.allergenCodes.some((code) => excluded.includes(code)),
        ),
      ).toBe(false);
    }
  });

  it('deduplicates meal IDs deterministically', () => {
    const original = meal('LUNCH', 1);
    const duplicate = { ...original, name: 'Duplicate representation' };
    expect(hardFilterMeals([duplicate, original], profile)).toHaveLength(1);
  });
});

describe('content-based feature vectors', () => {
  it('calculates cosine similarity and validates vector dimensions', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(() => cosineSimilarity([1], [1, 2])).toThrow(RangeError);
    expect(() => cosineSimilarity([], [])).toThrow(RangeError);
  });

  it('builds normalized nutrition, price, and one-hot diet features', () => {
    const candidate = {
      ...meal('BREAKFAST', 2),
      calories: 500,
      proteinG: 25,
      carbsG: 50,
      fatG: 20,
      pricePln: 1500,
      dietTags: ['VEGAN'],
    };
    const vector = mealFeatureVector(candidate, {
      maxCalories: 1000,
      maxPricePln: 3000,
      mealsPerDay: 5,
    });
    expect(vector.slice(0, 5)).toEqual([0.5, 0.2, 0.4, 0.36, 0.5]);
    expect(vector).toHaveLength(10);
    expect(vector[6]).toBe(1);
  });

  it('enriches preferences only when matching order history exists', () => {
    const pool = [meal('BREAKFAST', 1), meal('BREAKFAST', 2)];
    const context = createFeatureContext(pool);
    const base = preferenceFeatureVector(profile, context, pool);
    const missing = preferenceFeatureVector(
      { ...profile, preferredMealIds: ['missing'] },
      context,
      pool,
    );
    const enriched = preferenceFeatureVector(
      { ...profile, preferredMealIds: [pool[0].id] },
      context,
      pool,
    );
    expect(missing).toEqual(base);
    expect(enriched).not.toEqual(base);
  });
});

describe('stratified pool selection', () => {
  it('keeps available favorites in the similarity group and still excludes forbidden favorites', () => {
    const pool = largePool(60);
    const favorite = pool.find((dish) => dish.id === 'lunch-059')!;
    const excluded = pool.find((dish) => dish.id === 'lunch-056')!;
    const result = selectMealPool(
      pool,
      {
        ...profile,
        excludedAllergens: ['MILK'],
        preferredMealIds: [favorite.id, excluded.id],
      },
      { seed: 'test-favorite', poolVersion: 1, maxPerCategory: 1 },
    );
    expect(result.meals).toContainEqual(favorite);
    expect(result.fullPool).not.toContainEqual(excluded);
  });
  it('selects 40 unique meals per category from an equal 300-meal catalog', () => {
    const pool = largePool(60).map((candidate) => ({ ...candidate, isAvailable: true }));
    const result = selectMealPool(pool, profile, { seed: 'study-seed', poolVersion: 17 });
    expect(result.status).toBe('READY');
    expect(result.meals).toHaveLength(200);
    expect(new Set(result.meals.map(({ id }) => id)).size).toBe(200);
    for (const category of DEFAULT_OPTIMIZER_RULES.slots) {
      const source = pool.filter((candidate) => candidate.category === category);
      const selected = result.meals.filter((candidate) => candidate.category === category);
      expect(selected).toHaveLength(40);
      expect(selected.map(({ id }) => id)).toContain(
        source.reduce((highest, candidate) =>
          candidate.calories > highest.calories ? candidate : highest,
        ).id,
      );
      expect(selected.map(({ id }) => id)).toContain(
        source.reduce((cheapest, candidate) =>
          candidate.pricePln < cheapest.pricePln ? candidate : cheapest,
        ).id,
      );
    }
  });

  it('returns identical IDs and selection ID for the same seed and version', () => {
    const pool = largePool(60).map((candidate) => ({ ...candidate, isAvailable: true }));
    const first = selectMealPool(pool, profile, { seed: 'repeatable', poolVersion: 'v5' });
    const second = selectMealPool([...pool].reverse(), profile, {
      seed: 'repeatable',
      poolVersion: 'v5',
    });
    expect(second.meals.map(({ id }) => id)).toEqual(first.meals.map(({ id }) => id));
    expect(second.selectionId).toBe(first.selectionId);
  });

  it('accepts exactly four meals per category and can disable trimming', () => {
    const minimum = largePool(4).map((candidate) => ({ ...candidate, isAvailable: true }));
    const minimumResult = selectMealPool(minimum, profile, { seed: 'four', poolVersion: 1 });
    expect(minimumResult.status).toBe('READY');
    expect(minimumResult.minimumPerCategory).toBe(4);

    const full = largePool(60).map((candidate) => ({ ...candidate, isAvailable: true }));
    const untrimmed = selectMealPool(full, profile, {
      seed: 'benchmark',
      poolVersion: 2,
      trim: false,
    });
    expect(untrimmed.meals).toHaveLength(300);
  });

  it('reports too-small categories as a typed 422 error instead of a server error', () => {
    const pool = largePool(4)
      .filter((candidate) => candidate.category !== 'SNACK' || !candidate.id.endsWith('004'))
      .map((candidate) => ({ ...candidate, isAvailable: true }));
    const result = selectMealPool(pool, profile, { seed: 'small', poolVersion: 1 });
    expect(result).toMatchObject({
      status: 'INSUFFICIENT_MEALS',
      insufficientCategories: ['SNACK'],
    });
    expect(() => assertMealPoolReady(result)).toThrow(InsufficientMealPoolError);
    try {
      assertMealPoolReady(result);
    } catch (error) {
      expect(error).toMatchObject({ statusCode: 422, code: 'INSUFFICIENT_MEALS' });
    }
  });
});

describe('preference vector cache', () => {
  it('reuses a profile/menu-version cache entry and separates new menu versions', async () => {
    const values = new Map<string, string>();
    let writes = 0;
    const cache = {
      async get(key: string) {
        return values.get(key) ?? null;
      },
      async set(key: string, value: string, _mode: 'EX', _ttl: number) {
        writes += 1;
        values.set(key, value);
        return 'OK';
      },
    };
    const pool = largePool(4).map((candidate) => ({ ...candidate, isAvailable: true }));
    const first = await getCachedPreferenceVector({
      cache,
      userId: 'user-1',
      menuVersion: 10,
      profile,
      meals: pool,
    });
    const second = await getCachedPreferenceVector({
      cache,
      userId: 'user-1',
      menuVersion: 10,
      profile,
      meals: pool,
    });
    await getCachedPreferenceVector({
      cache,
      userId: 'user-1',
      menuVersion: 11,
      profile,
      meals: pool,
    });
    expect(second).toEqual(first);
    expect(writes).toBe(2);
  });
});
