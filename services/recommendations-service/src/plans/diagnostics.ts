import { AppError } from '@nutriplan/common';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { hardFilterMeals } from '../filtering/content-based.ts';

/** Bounds only: failure to find a heuristic solution is never a proof of infeasibility. */
export function diagnoseMealPool(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
): void {
  const allowed = hardFilterMeals(meals, profile);
  const categories = rules.slots.map((slot) => ({
    slot,
    meals: allowed.filter((meal) => meal.category === slot),
  }));
  const minimumPerCategory = Math.ceil(rules.days / rules.maximumMealRepeats);
  const insufficient = categories.filter((category) => category.meals.length < minimumPerCategory);
  if (insufficient.length)
    throw new AppError(
      'Za mało dozwolonych posiłków. Zmień preferencje lub skontaktuj się z obsługą w sprawie oferty.',
      {
        statusCode: 422,
        code: 'INSUFFICIENT_MEALS',
        details: {
          minimumPerCategory,
          categories: insufficient.map((category) => ({
            category: category.slot,
            available: category.meals.length,
          })),
          suggestion:
            'Sprawdź preferencje dietetyczne i nielubiane składniki. Nie usuwaj alergii tylko po to, by uzyskać plan.',
        },
      },
    );
  // The cheapest allowed weekly selection, with repeat capacity, is a lower bound
  // even before the nutritional constraints are imposed.
  const minimumBudgetPln = categories.reduce((sum, category) => {
    const cheapest = [...category.meals].sort((a, b) => a.pricePln - b.pricePln);
    let remaining = rules.days;
    for (const meal of cheapest) {
      const count = Math.min(remaining, rules.maximumMealRepeats);
      sum += count * meal.pricePln;
      remaining -= count;
      if (!remaining) break;
    }
    return sum;
  }, 0);
  if (minimumBudgetPln > profile.weeklyBudgetPln)
    throw new AppError(
      `Zwiększ budżet do co najmniej ${(minimumBudgetPln / 100).toFixed(2)} zł tygodniowo.`,
      {
        statusCode: 422,
        code: 'BUDGET_TOO_LOW',
        details: {
          minimumBudgetPln,
          weeklyBudgetPln: profile.weeklyBudgetPln,
          suggestion:
            'Dolna granica uwzględnia ceny i powtórzenia. Spełnienie celów odżywczych może wymagać wyższego budżetu. Zmień profil i wygeneruj nowy plan.',
        },
      },
    );
  const minimumCalories = categories.reduce(
    (sum, category) => sum + Math.min(...category.meals.map((meal) => meal.calories)),
    0,
  );
  const maximumCalories = categories.reduce(
    (sum, category) => sum + Math.max(...category.meals.map((meal) => meal.calories)),
    0,
  );
  const requiredMinimum = profile.targetCalories * (1 - rules.calorieTolerance);
  const requiredMaximum = profile.targetCalories * (1 + rules.calorieTolerance);
  if (maximumCalories < requiredMinimum || minimumCalories > requiredMaximum)
    throw new AppError('Cel kaloryczny jest nieosiągalny przy dostępnej ofercie i preferencjach.', {
      statusCode: 422,
      code: 'CALORIE_TARGET_UNREACHABLE',
      details: {
        minimumCalories,
        maximumCalories,
        requiredMinimum,
        requiredMaximum,
        suggestion:
          'Sprawdź preferencje lub wybierz inną ofertę. Ewentualna zmiana celu wymaga edycji profilu i nowej generacji.',
      },
    });
}
