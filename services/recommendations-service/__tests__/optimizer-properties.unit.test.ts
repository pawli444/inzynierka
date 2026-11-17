import fc from 'fast-check';
import { GreedyOptimizer } from '../src/optimizers/greedy.ts';
import { MilpOptimizer } from '../src/optimizers/milp.ts';
import { GeneticOptimizer } from '../src/optimizers/genetic.ts';
import { MEAL_SLOTS, type CandidateMeal, type OptimizationProfile } from '../src/domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { evaluatePlan } from '../src/evaluation/evaluate-plan.ts';

const allergens = ['MILK', 'GLUTEN', 'NUTS', 'SOY', 'EGGS'] as const;
const instances = fc
  .record({
    excluded: fc.uniqueArray(fc.constantFrom(...allergens), { minLength: 1, maxLength: 4 }),
    days: fc.integer({ min: 1, max: 3 }),
    slots: fc.integer({ min: 2, max: 5 }),
    variants: fc.integer({ min: 2, max: 4 }),
    protein: fc.integer({ min: 10, max: 30 }),
    carbs: fc.integer({ min: 30, max: 70 }),
    fat: fc.integer({ min: 5, max: 15 }),
    price: fc.integer({ min: 100, max: 2000 }),
    seed: fc.integer(),
  })
  .map((input) => {
    const slots = MEAL_SLOTS.slice(0, input.slots);
    const calories = 4 * input.protein + 4 * input.carbs + 9 * input.fat;
    const profile: OptimizationProfile = {
      targetCalories: calories * input.slots,
      targetProteinG: input.protein * input.slots,
      targetCarbsG: input.carbs * input.slots,
      targetFatG: input.fat * input.slots,
      weeklyBudgetPln: input.days * input.slots * (input.price + input.variants) + 1000,
      excludedAllergens: input.excluded,
    };
    const meals: CandidateMeal[] = slots.flatMap((category) => {
      const safe = Array.from({ length: input.variants }, (_, i) => ({
        id: `${category}-safe-${i}`,
        name: category,
        category,
        pricePln: input.price + i,
        calories,
        proteinG: input.protein,
        carbsG: input.carbs,
        fatG: input.fat,
        allergenCodes: allergens.filter((code) => !input.excluded.includes(code)),
        isAvailable: true,
      }));
      // A cheaper forbidden meal would win the cost comparison without filtering.
      return [
        ...safe,
        { ...safe[0], id: `${category}-poison`, pricePln: 1, allergenCodes: [...input.excluded] },
        { ...safe[0], id: `${category}-unavailable`, pricePln: 1, isAvailable: false },
      ];
    });
    if (input.seed % 2) meals.reverse();
    return {
      profile,
      meals,
      seed: String(input.seed),
      rules: {
        ...DEFAULT_OPTIMIZER_RULES,
        days: input.days,
        slots,
        maximumMealRepeats: input.days,
      },
    };
  });

for (const [name, optimizer] of [
  ['GREEDY', new GreedyOptimizer()],
  ['MILP', new MilpOptimizer()],
  [
    'GENETIC',
    new GeneticOptimizer({
      config: { populationSize: 4, eliteCount: 1, maxGenerations: 3, stagnationGenerations: 4 },
    }),
  ],
] as const) {
  it(`${name}: 200 feasible randomized instances preserve allergies, categories and input snapshots`, async () => {
    await fc.assert(
      fc.asyncProperty(instances, async ({ profile, meals, rules, seed }) => {
        const snapshot = structuredClone({ profile, meals, rules });
        const result = await optimizer.solve(profile, meals, {
          rules,
          seed,
          timeLimitMs: 1000,
          hardTimeoutMs: 5000,
        });
        // All generated instances have a known feasible combination. No vacuous
        // 'if feasible' checks and no skipped/shrunk-away infeasible cases.
        expect(result.feasible).toBe(true);
        expect(result.plan).not.toBeNull();
        expect(result.plan!.days).toHaveLength(rules.days);
        for (const day of result.plan!.days) {
          expect(day.items.map((item) => item.slot)).toEqual(rules.slots);
          for (const { slot, meal } of day.items) {
            expect(meal.category).toBe(slot);
            expect(meal.isAvailable).not.toBe(false);
            expect(
              meal.allergenCodes.some((code) => profile.excludedAllergens.includes(code)),
            ).toBe(false);
            expect(meals.some((candidate) => candidate.id === meal.id)).toBe(true);
          }
        }
        expect(evaluatePlan(result.plan!, profile, rules).feasible).toBe(true);
        expect({ profile, meals, rules }).toEqual(snapshot);
      }),
      { numRuns: 200, seed: 1212026 },
    );
  }, 120000);
}
