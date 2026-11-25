import { ServiceUnavailableError } from '@nutriplan/common';
import { createHash } from 'node:crypto';
import type { MealPlanCandidate, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import type { getOwnedPlan } from './repository.ts';
import type { AiProvider } from '../ai/groq.ts';
import { AI_DISCLAIMER } from '../ai/context.ts';
import { z } from 'zod';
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

const topics = ['CALORIES', 'MACROS', 'BUDGET', 'VARIETY'] as const;
const outlineSchema = z
  .object({
    day: z.int().min(1).max(7),
    topics: z
      .array(z.enum(topics))
      .length(topics.length)
      .refine((order) => new Set(order).size === topics.length),
  })
  .strict();
type Explanation = ReturnType<typeof explainStoredPlan>;
type Outline = z.infer<typeof outlineSchema>;
const decimal = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' });

function parseOutline(text: string, days: Explanation['days']): Outline | null {
  try {
    const parsed = outlineSchema.safeParse(JSON.parse(text));
    return parsed.success && days.some(({ day }) => day === parsed.data.day) ? parsed.data : null;
  } catch {
    return null;
  }
}

function renderOutline(explanation: Explanation, outline: Outline) {
  const day = explanation.days.find(({ day }) => day === outline.day)!;
  const number = (value: number) => decimal.format(value);
  const value = (amount: number) => money.format(amount / 100);
  const { targets, totalCostPln, weeklyBudgetPln, uniqueMeals } = explanation;
  const text: Record<(typeof topics)[number], string> = {
    CALORIES: `Dzień ${day.day} obejmuje ${number(day.calories)} kcal przy celu ${number(targets.calories)} kcal zapisanym w planie.`,
    MACROS: `W dniu ${day.day} w jadłospisie jest ${number(day.proteinG)} g białka, ${number(day.carbsG)} g węglowodanów i ${number(day.fatG)} g tłuszczu.`,
    BUDGET: `Jadłospis kosztuje ${value(totalCostPln)} przy budżecie ${value(weeklyBudgetPln)}.`,
    VARIETY: `W planie wykorzystano ${number(uniqueMeals)} różnych posiłków.`,
  };
  // Every numerical phrase binds a typed field to its unit in application code.
  return [...outline.topics.map((topic) => text[topic]), AI_DISCLAIMER].join('\n\n');
}

export async function narratePlan(
  explanation: Explanation,
  provider: AiProvider,
  cache?: PoolCache,
) {
  // The provider chooses emphasis and an example day from anonymous plan metrics.
  const summary = JSON.stringify({
    targets: explanation.targets,
    days: explanation.days.map(({ day, calories, proteinG, carbsG, fatG }) => ({
      day,
      calories,
      proteinG,
      carbsG,
      fatG,
    })),
    totalCostPln: explanation.totalCostPln,
    weeklyBudgetPln: explanation.weeklyBudgetPln,
    uniqueMeals: explanation.uniqueMeals,
  });
  const key = `recommendations:explanation:v2:${createHash('sha256').update(summary).digest('hex')}`;
  try {
    const cached = await cache?.get(key);
    const outline = cached ? parseOutline(cached, explanation.days) : null;
    if (outline) return renderOutline(explanation, outline);
  } catch {
    /* cache is optional */
  }
  const reply = await provider.complete([
    {
      role: 'system',
      content: `Wybierz dzień przykładowy i kolejność tematów. Zwróć wyłącznie obiekt JSON w formacie {"day":1,"topics":["CALORIES","MACROS","BUDGET","VARIETY"]}. Użyj każdego tematu dokładnie raz, a dzień wybierz z danych.\nDANE: ${summary}`,
    },
    { role: 'user', content: 'Zacznij od tematu, który najbardziej wyróżnia ten jadłospis.' },
  ]);
  const outline = parseOutline(reply.text, explanation.days);
  if (!outline)
    throw new ServiceUnavailableError(
      'Nie można zweryfikować układu wyjaśnienia AI. Liczbowe podsumowanie planu jest nadal dostępne.',
    );
  try {
    await cache?.set(key, JSON.stringify(outline), 'EX', 1800);
  } catch {
    /* cache is optional */
  }
  return renderOutline(explanation, outline);
}
