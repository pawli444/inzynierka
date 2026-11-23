import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import type { LP } from 'glpk.js/node';
import seedrandom from 'seedrandom';
import { GENERATION_POLICY } from '../config/generation-policy.ts';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { prepareMilpMealPool } from './milp-model.ts';
import { solveMilpInWorker } from './milp-worker.ts';
import type { Optimizer, OptimizerOptions, OptimizerResult } from './types.ts';

interface DayMenu {
  meals: CandidateMeal[];
  cost: number;
  objective: number;
}

function scoreDay(
  meals: CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
): DayMenu | null {
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;
  let cost = 0;
  for (const meal of meals) {
    calories += meal.calories;
    protein += meal.proteinG;
    carbs += meal.carbsG;
    fat += meal.fatG;
    cost += meal.pricePln;
  }
  if (
    calories < profile.targetCalories * (1 - rules.calorieTolerance) ||
    calories > profile.targetCalories * (1 + rules.calorieTolerance) ||
    protein < profile.targetProteinG * rules.minimumProteinFactor ||
    fat > profile.targetFatG * rules.maximumFatFactor
  )
    return null;

  const calorieError = Math.abs(calories - profile.targetCalories) / profile.targetCalories;
  const macroError =
    (Math.abs(protein - profile.targetProteinG) / profile.targetProteinG +
      Math.abs(carbs - profile.targetCarbsG) / profile.targetCarbsG +
      Math.abs(fat - profile.targetFatG) / profile.targetFatG) /
    3;
  const objective =
    (rules.weights.calories * calorieError + rules.weights.macros * macroError) / rules.days +
    (rules.weights.cost * cost) / profile.weeklyBudgetPln;
  return { meals, cost, objective };
}

async function sampleMenus(
  pool: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
  seed: string,
  deadline: number,
) {
  const allowed = prepareMilpMealPool(pool, profile);
  const slots = rules.slots.map((slot) => allowed.filter((meal) => meal.category === slot));
  if (slots.some((group) => !group.length)) return [];
  const random = seedrandom(seed);
  const candidates = new Map<string, DayMenu>();
  for (let i = 0; i < GENERATION_POLICY.dayMenuMilp.samples; i++) {
    if (i % 512 === 0) {
      await setImmediate();
      if (performance.now() >= deadline) return [];
    }
    const meals = slots.map((group) => group[Math.floor(random() * group.length)]);
    const candidate = scoreDay(meals, profile, rules);
    if (candidate) candidates.set(JSON.stringify(meals.map((meal) => meal.id)), candidate);
  }
  return [...candidates.values()]
    .sort((a, b) => a.objective - b.objective)
    .slice(0, GENERATION_POLICY.dayMenuMilp.maxColumns);
}

function buildDayMenuProblem(
  menus: DayMenu[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
): LP {
  const repeats = new Map<string, { name: string; coef: number }[]>();
  const names = menus.map((menu, index) => {
    const name = 'day_menu_' + index;
    for (const meal of menu.meals) {
      const terms = repeats.get(meal.id) ?? [];
      terms.push({ name, coef: 1 });
      repeats.set(meal.id, terms);
    }
    return name;
  });
  return {
    name: 'sampled_day_menus',
    binaries: names,
    objective: {
      direction: 1,
      name: 'normalized_objective',
      vars: menus.map((menu, i) => ({ name: names[i], coef: menu.objective })),
    },
    subjectTo: [
      {
        name: 'week_length',
        vars: names.map((name) => ({ name, coef: 1 })),
        bnds: { type: 5, lb: rules.days, ub: rules.days },
      },
      {
        name: 'weekly_budget',
        vars: menus.map((menu, i) => ({ name: names[i], coef: menu.cost })),
        bnds: { type: 3, lb: 0, ub: profile.weeklyBudgetPln },
      },
      ...[...repeats.values()].map((vars, i) => ({
        name: 'weekly_repeat_' + i,
        vars,
        bnds: { type: 3, lb: 0, ub: rules.maximumMealRepeats },
      })),
    ],
  };
}

/** Restricted HTTP first attempt. Either outcome leaves the full assignment MILP available. */
export class DayMenuMilpOptimizer implements Optimizer {
  readonly name = 'MILP' as const;
  readonly #runWorker: typeof solveMilpInWorker;

  constructor({ runWorker = solveMilpInWorker }: { runWorker?: typeof solveMilpInWorker } = {}) {
    this.#runWorker = runWorker;
  }

  async solve(
    profile: OptimizationProfile,
    pool: readonly CandidateMeal[],
    options: OptimizerOptions = {},
  ): Promise<OptimizerResult> {
    const start = performance.now();
    const rules = options.rules ?? DEFAULT_OPTIMIZER_RULES;
    const limit = GENERATION_POLICY.dayMenuMilp;
    const deadline =
      start + Math.min(limit.wallLimitMs, options.hardTimeoutMs ?? limit.wallLimitMs);
    const base = { algorithm: this.name, plan: null, feasible: false, evaluation: null };
    const miss = (status: 'TIMEOUT' | 'NO_FEASIBLE_PLAN'): OptimizerResult => ({
      ...base,
      status,
      solveTimeMs: performance.now() - start,
    });
    const menus = await sampleMenus(pool, profile, rules, options.seed ?? '', deadline);
    if (menus.length < rules.days)
      return miss(performance.now() >= deadline ? 'TIMEOUT' : 'NO_FEASIBLE_PLAN');
    const problem = buildDayMenuProblem(menus, profile, rules);
    const remaining = deadline - performance.now();
    if (remaining <= 0) return miss('TIMEOUT');
    const solved = await this.#runWorker(
      problem,
      {
        msglev: 0,
        presol: true,
        tmlim:
          Math.min(limit.solverLimitMs, options.timeLimitMs ?? limit.solverLimitMs, remaining) /
          1000,
      },
      { hardTimeoutMs: remaining },
    );
    const raw = solved.result;
    if (!raw || performance.now() >= deadline) return miss('TIMEOUT');
    // GLP_UNDEF: the native limit elapsed without a feasible incumbent.
    if (raw.result.status === 1) return miss('TIMEOUT');
    // GLP_FEAS or GLP_OPT only certifies a solution within the sampled columns.
    if (raw.result.status !== 2 && raw.result.status !== 5) return miss('NO_FEASIBLE_PLAN');
    const chosen = menus.filter((_, i) => raw.result.vars[problem.binaries![i]] > 0.5);
    const plan = {
      days: chosen.map((menu, i) => ({
        day: i + 1,
        items: menu.meals.map((meal) => ({ slot: meal.category, meal })),
      })),
    };
    const evaluation = evaluatePlan(plan, profile, rules);
    if (!evaluation.feasible) return miss('NO_FEASIBLE_PLAN');
    const wallTimeMs = performance.now() - start;
    return {
      algorithm: this.name,
      status: 'FEASIBLE',
      plan,
      evaluation,
      feasible: true,
      solveTimeMs: wallTimeMs,
      diagnostics: {
        wallTimeMs,
        solverTimeMs: raw.time * 1000,
        solverStatus: raw.result.status,
        rawObjective: raw.result.z,
        objectiveDifference: Math.abs(raw.result.z - evaluation.objectiveValue),
      },
    };
  }
}
