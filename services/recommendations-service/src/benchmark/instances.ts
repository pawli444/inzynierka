import { createHash } from 'node:crypto';
import seedrandom from 'seedrandom';
import {
  MEAL_SLOTS,
  type CandidateMeal,
  type MealPlanCandidate,
  type OptimizationProfile,
  type OptimizerRules,
} from '../domain/types.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../evaluation/config.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { hardFilterMeals } from '../filtering/content-based.ts';
import { SLOT_CALORIE_SHARES } from '../optimizers/greedy.ts';
import {
  BENCHMARK_SCENARIOS,
  getBenchmarkScenario,
  type BenchmarkScenarioId,
  type BenchmarkSplit,
} from './scenarios.ts';

export const INSTANCE_GENERATOR_VERSION = 'synthetic-v1';

export interface BenchmarkInstance {
  id: string;
  scenarioId: BenchmarkScenarioId;
  split: BenchmarkSplit;
  instanceIndex: number;
  seed: string;
  generatorVersion: string;
  dataHash: string;
  profile: OptimizationProfile;
  rules: OptimizerRules;
  meals: CandidateMeal[];
  /** Validation only: never pass the witness or proof to a measured optimizer. */
  feasibility:
    | { kind: 'WITNESS'; plan: MealPlanCandidate }
    | { kind: 'BUDGET_LOWER_BOUND'; minimumWeeklyCostGrosze: number };
}

export interface InstanceOptions {
  scenarioId: BenchmarkScenarioId;
  split: BenchmarkSplit;
  instanceIndex: number;
  masterSeed?: string;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Hash the measured inputs, not timestamps or the feasibility certificate. */
export function benchmarkDataHash(
  instance: Pick<BenchmarkInstance, 'profile' | 'rules' | 'meals'>,
) {
  return digest({ profile: instance.profile, rules: instance.rules, meals: instance.meals });
}

export function validateBenchmarkInstance(instance: BenchmarkInstance): void {
  const scenario = getBenchmarkScenario(instance.scenarioId);
  if (instance.dataHash !== benchmarkDataHash(instance)) throw new Error('Benchmark hash mismatch');
  if (!Number.isFinite(instance.profile.weeklyBudgetPln) || instance.profile.weeklyBudgetPln <= 0) {
    throw new Error('Benchmark budget must be positive and finite');
  }
  if ((instance.scenarioId === 'S8') !== (instance.feasibility.kind === 'BUDGET_LOWER_BOUND')) {
    throw new Error('Unexpected benchmark feasibility certificate');
  }
  if (instance.meals.length !== scenario.menuSize)
    throw new Error('Unexpected benchmark menu size');
  const byId = new Map(instance.meals.map((meal) => [meal.id, meal]));
  if (byId.size !== instance.meals.length) throw new Error('Duplicate benchmark meal ID');
  if (
    MEAL_SLOTS.some(
      (slot) =>
        instance.meals.filter((meal) => meal.category === slot).length !==
        scenario.menuSize / MEAL_SLOTS.length,
    )
  ) {
    throw new Error('Benchmark categories must be balanced');
  }
  for (const meal of instance.meals) {
    const nutrients = [meal.calories, meal.proteinG, meal.carbsG, meal.fatG];
    if (
      nutrients.some((value) => !Number.isFinite(value) || value <= 0) ||
      !Number.isSafeInteger(meal.pricePln) ||
      meal.pricePln < scenario.minimumPriceGrosze
    ) {
      throw new Error('Invalid benchmark meal nutrition or price');
    }
    if (Math.abs(meal.calories - (4 * meal.proteinG + 4 * meal.carbsG + 9 * meal.fatG)) > 0.02) {
      throw new Error('Inconsistent benchmark meal energy');
    }
  }
  const allowed = new Map(
    hardFilterMeals(instance.meals, instance.profile).map((meal) => [meal.id, meal]),
  );
  const certificate = instance.feasibility;
  if (certificate.kind === 'WITNESS') {
    // Rebuild from the measured menu, so an edited certificate cannot invent meals.
    const plan: MealPlanCandidate = {
      days: certificate.plan.days.map((day) => ({
        day: day.day,
        items: day.items.map(({ slot, meal }) => {
          const canonical = allowed.get(meal.id);
          if (!canonical || JSON.stringify(canonical) !== JSON.stringify(meal)) {
            throw new Error('Witness meal is missing, forbidden, or differs from the menu');
          }
          return { slot, meal: canonical };
        }),
      })),
    };
    if (!evaluatePlan(plan, instance.profile, instance.rules).feasible) {
      throw new Error('Benchmark witness violates optimizer constraints');
    }
  } else {
    const minimumPrice = Math.min(...instance.meals.map((meal) => meal.pricePln));
    const lowerBound = minimumPrice * instance.rules.days * instance.rules.slots.length;
    if (
      !Number.isFinite(lowerBound) ||
      certificate.minimumWeeklyCostGrosze !== lowerBound ||
      lowerBound <= instance.profile.weeklyBudgetPln
    ) {
      throw new Error('Benchmark infeasibility proof is invalid');
    }
  }
}

export function generateBenchmarkInstance(options: InstanceOptions): BenchmarkInstance {
  const { scenarioId, split, instanceIndex, masterSeed = 'nutriplan-benchmark-v1' } = options;
  if (split !== 'tuning' && split !== 'evaluation') throw new RangeError('Invalid benchmark split');
  if (!Number.isSafeInteger(instanceIndex) || instanceIndex < 0)
    throw new RangeError('instanceIndex must be a non-negative integer');
  if (!masterSeed.trim()) throw new RangeError('masterSeed cannot be empty');
  const scenario = getBenchmarkScenario(scenarioId);
  // Tuple encoding avoids ambiguous seeds when masterSeed contains separators.
  const seed = digest([INSTANCE_GENERATOR_VERSION, masterSeed, split, scenarioId, instanceIndex]);
  const random = seedrandom(seed);
  const between = (minimum: number, maximum: number) => minimum + random() * (maximum - minimum);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const proteinShare = (scenario.goal === 'MAINTENANCE' ? 0.25 : 0.3) + between(-0.015, 0.015);
  const fatShare = (scenario.goal === 'MUSCLE_GAIN' ? 0.25 : 0.3) + between(-0.015, 0.015);
  const profile: OptimizationProfile = {
    targetCalories: scenario.calories,
    targetProteinG: round((scenario.calories * proteinShare) / 4),
    targetCarbsG: round((scenario.calories * (1 - proteinShare - fatShare)) / 4),
    targetFatG: round((scenario.calories * fatShare) / 9),
    weeklyBudgetPln: scenario.budgetGrosze,
    excludedAllergens: [...scenario.excludedAllergens],
    requiredDietTags: [...scenario.requiredDietTags],
  };
  const rules: OptimizerRules = {
    ...DEFAULT_OPTIMIZER_RULES,
    slots: [...MEAL_SLOTS],
    weights: { ...DEFAULT_OPTIMIZER_RULES.weights },
    calorieTolerance: scenario.calorieTolerance,
  };
  const meals: CandidateMeal[] = [];
  const witnessBySlot = new Map<string, CandidateMeal[]>();
  const perCategory = scenario.menuSize / MEAL_SLOTS.length;
  for (const category of MEAL_SLOTS) {
    const witnessMeals: CandidateMeal[] = [];
    for (let index = 0; index < perCategory; index += 1) {
      // Four ordinary menu entries cover seven days with the repeat limit of two.
      const isWitness = index < Math.ceil(rules.days / rules.maximumMealRepeats);
      const variation = isWitness ? 0.015 : 0.45;
      const calories = Math.round(
        scenario.calories * SLOT_CALORIE_SHARES[category] * between(1 - variation, 1 + variation),
      );
      const mealProteinShare =
        proteinShare * between(isWitness ? 0.98 : 0.65, isWitness ? 1.02 : 1.35);
      const mealFatShare = fatShare * between(isWitness ? 0.98 : 0.65, isWitness ? 1.02 : 1.35);
      const meal: CandidateMeal = {
        id: digest([seed, category, index]).slice(0, 24),
        name: '',
        category,
        calories,
        proteinG: round((calories * mealProteinShare) / 4),
        carbsG: round((calories * (1 - mealProteinShare - mealFatShare)) / 4),
        fatG: round((calories * mealFatShare) / 9),
        pricePln: Math.floor(between(scenario.minimumPriceGrosze, isWitness ? 950 : 1801)),
        allergenCodes:
          isWitness || random() < 0.5 ? [] : [['GLUTEN', 'MILK', 'NUTS'][Math.floor(random() * 3)]],
        dietTags: isWitness || random() < 0.65 ? ['VEGETARIAN'] : [],
        ingredientCodes: [],
        isAvailable: true,
        version: 1,
      };
      meal.name = `Synthetic meal ${meal.id}`;
      meals.push(meal);
      if (isWitness) witnessMeals.push(meal);
    }
    witnessBySlot.set(category, witnessMeals);
  }
  // IDs, labels and input positions do not disclose the certificate entries.
  for (let index = meals.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [meals[index], meals[other]] = [meals[other], meals[index]];
  }
  const feasibility: BenchmarkInstance['feasibility'] =
    scenarioId === 'S8'
      ? {
          kind: 'BUDGET_LOWER_BOUND',
          minimumWeeklyCostGrosze:
            Math.min(...meals.map((meal) => meal.pricePln)) * rules.days * rules.slots.length,
        }
      : {
          kind: 'WITNESS',
          plan: {
            days: Array.from({ length: rules.days }, (_, day) => ({
              day: day + 1,
              items: MEAL_SLOTS.map((slot) => {
                const candidates = witnessBySlot.get(slot)!;
                return { slot, meal: candidates[day % candidates.length] };
              }),
            })),
          },
        };
  const input = { profile, rules, meals };
  const instance: BenchmarkInstance = {
    id: `${scenarioId}-${split}-${instanceIndex}-${seed.slice(0, 12)}`,
    scenarioId,
    split,
    instanceIndex,
    seed,
    generatorVersion: INSTANCE_GENERATOR_VERSION,
    dataHash: benchmarkDataHash(input),
    ...input,
    feasibility,
  };
  validateBenchmarkInstance(instance);
  return instance;
}

/** Fresh inputs per algorithm: no certificate, ranking, trimming or shared mutable objects. */
export function benchmarkSolverInput(instance: BenchmarkInstance) {
  validateBenchmarkInstance(instance);
  return structuredClone({
    profile: instance.profile,
    rules: instance.rules,
    mealPool: hardFilterMeals(instance.meals, instance.profile),
  });
}

export function generateBenchmarkSuite({
  split,
  instancesPerScenario = 5,
  masterSeed,
}: {
  split: BenchmarkSplit;
  instancesPerScenario?: number;
  masterSeed?: string;
}): BenchmarkInstance[] {
  if (!Number.isSafeInteger(instancesPerScenario) || instancesPerScenario < 5) {
    throw new RangeError('A benchmark suite requires at least five instances per scenario');
  }
  return BENCHMARK_SCENARIOS.flatMap(({ id: scenarioId }) =>
    Array.from({ length: instancesPerScenario }, (_, instanceIndex) =>
      generateBenchmarkInstance({ scenarioId, split, instanceIndex, masterSeed }),
    ),
  );
}
