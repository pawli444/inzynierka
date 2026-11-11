import { ServiceUnavailableError } from '@nutriplan/common';
import { createHash } from 'node:crypto';
import type { MealPlanCandidate, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import type { getOwnedPlan } from './repository.ts';
import type { AiProvider } from '../ai/groq.ts';
import { AI_DISCLAIMER } from '../ai/context.ts';
import { checkedAdvisorOutput } from '../ai/policy.ts';
import type { PoolCache } from './pool-cache.ts';

export function explainStoredPlan(plan: Awaited<ReturnType<typeof getOwnedPlan>>) {
  const snapshot = plan.inputSnapshot as unknown as {
    profile: OptimizationProfile;
    rules: OptimizerRules;
    rejectedMeals?: Array<{ mealId: string; mealName: string; reasons: string[] }> | null;
  };
  const candidate: MealPlanCandidate = {
    days: plan.days.map((day) => ({
      day: day.dayOfWeek,
      items: day.items.map((item) => ({
        slot: item.slot,
        meal: {
          id: item.mealId,
          name: item.mealName,
          category: item.slot,
          calories: item.calories,
          proteinG: Number(item.proteinG),
          carbsG: Number(item.carbsG),
          fatG: Number(item.fatG),
          pricePln: item.pricePln,
          allergenCodes: item.allergenCodes,
        },
      })),
    })),
  };
  const evaluation = evaluatePlan(candidate, snapshot.profile, snapshot.rules);
  const profile = snapshot.profile;
  return {
    targets: {
      calories: profile.targetCalories,
      proteinG: profile.targetProteinG,
      carbsG: profile.targetCarbsG,
      fatG: profile.targetFatG,
    },
    calorieCorridor: {
      minimum: profile.targetCalories * (1 - snapshot.rules.calorieTolerance),
      maximum: profile.targetCalories * (1 + snapshot.rules.calorieTolerance),
    },
    days: evaluation.dailyTotals.map((totals) => ({
      ...totals,
      calorieTargetPct: (totals.calories / profile.targetCalories) * 100,
      proteinTargetPct: (totals.proteinG / profile.targetProteinG) * 100,
      carbsTargetPct: (totals.carbsG / profile.targetCarbsG) * 100,
      fatTargetPct: (totals.fatG / profile.targetFatG) * 100,
      slots: candidate.days
        .find((day) => day.day === totals.day)!
        .items.map(({ slot, meal }) => ({
          slot,
          calories: meal.calories,
          dailyCaloriesPct: (meal.calories / Math.max(1, totals.calories)) * 100,
        })),
    })),
    totalCostPln: evaluation.totalCost,
    totalCostZloty: evaluation.totalCost / 100,
    weeklyBudgetPln: profile.weeklyBudgetPln,
    weeklyBudgetZloty: profile.weeklyBudgetPln / 100,
    budgetUsedPct: (evaluation.totalCost / profile.weeklyBudgetPln) * 100,
    uniqueMeals: evaluation.uniqueMeals,
    diversityScore: evaluation.diversityScore,
    diversityEntropy: evaluation.diversityEntropy,
    calorieMape: evaluation.calorieMape,
    macroMape: evaluation.macroMape,
    feasible: evaluation.feasible,
    constraintViolations: evaluation.constraintViolations,
    rejectedMeals: snapshot.rejectedMeals ?? null,
    calorieFilteringNote:
      'Korytarz kalorii dotyczy całego dnia. Samo pominięcie posiłku nie dowodzi, że ma nieprawidłową kaloryczność.',
  };
}

export async function narratePlan(
  explanation: ReturnType<typeof explainStoredPlan>,
  provider: AiProvider,
  cache?: PoolCache,
) {
  // No meal names, IDs, restrictions or other free-form metadata are sent to the provider.
  const context = Object.fromEntries(
    Object.entries(explanation).filter(
      ([key]) => !['rejectedMeals', 'constraintViolations'].includes(key),
    ),
  );
  const numeric = JSON.stringify(context, (_key, value) =>
    typeof value === 'number' ? Math.round(value * 100) / 100 : value,
  );
  const numberPattern = /-?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?/g;
  const normalizeNumber = (value: string) => String(Number(value.replace(',', '.')));
  const allowed = new Set(
    (numeric.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? []).map(normalizeNumber),
  );
  const key = `recommendations:explanation:${createHash('sha256').update(numeric).digest('hex')}`;
  const valid = (text: string) =>
    (text.match(numberPattern) ?? []).every((value) => allowed.has(normalizeNumber(value)));
  try {
    const saved = await cache?.get(key);
    if (saved && valid(saved)) return saved;
  } catch {
    /* cache is optional */
  }
  const reply = await provider.complete([
    {
      role: 'system',
      content: `Wyjaśnij krótko po polsku zapisany jadłospis. Używaj wyłącznie liczb z danych, bez przeliczania i zaokrąglania. Nie dopisuj porad medycznych ani nowych celów. Nie zmieniasz planu. ${AI_DISCLAIMER}\nDANE: ${numeric}`,
    },
    {
      role: 'user',
      content: 'Wyjaśnij realizację kalorii i makro, koszt oraz różnorodność planu.',
    },
  ]);
  const text = `${checkedAdvisorOutput(reply.text)}\n\n${AI_DISCLAIMER}`;
  if (!valid(text))
    throw new ServiceUnavailableError(
      'Wyjaśnienie AI zawiera niezweryfikowane liczby; część liczbowa planu jest nadal dostępna',
    );
  try {
    await cache?.set(key, text, 'EX', 1800);
  } catch {
    /* optional */
  }
  return text;
}
