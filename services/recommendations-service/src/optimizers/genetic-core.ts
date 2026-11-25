import { performance } from 'node:perf_hooks';
import seedrandom, { type PRNG } from 'seedrandom';
import type {
  CandidateMeal,
  MealCategory,
  MealPlanCandidate,
  OptimizationProfile,
  OptimizerRules,
  PlanEvaluation,
} from '../domain/types.ts';
import { evaluatePlan } from '../evaluation/evaluate-plan.ts';
import { SLOT_CALORIE_SHARES } from './greedy.ts';
import { OPTIMIZER_DEFAULTS } from '../config/optimizer-defaults.ts';
import { fixedMealIndices } from './fixed-assignments.ts';
import type { FixedAssignment } from './types.ts';

export interface GeneticConfig {
  populationSize: number;
  maxGenerations: number;
  crossoverRate: number;
  mutationRate: number;
  targetedMutationRate: number;
  eliteCount: number;
  tournamentSize: number;
  stagnationGenerations: number;
  penaltyWeight: number;
  seed: string;
  timeLimitMs?: number;
}

export const DEFAULT_GENETIC_CONFIG: Readonly<GeneticConfig> = Object.freeze({
  ...OPTIMIZER_DEFAULTS.genetic,
});

export interface GeneticContext {
  meals: readonly CandidateMeal[];
  profile: OptimizationProfile;
  rules: OptimizerRules;
  config: GeneticConfig;
  categoryIndices: ReadonlyMap<MealCategory, readonly number[]>;
  fixedGenes: ReadonlyMap<number, number>;
  chromosomeLength: number;
}

export interface GeneticIndividual {
  chromosome: number[];
  evaluation: PlanEvaluation;
  violationMagnitude: number;
  fitness: number;
}

export interface ConvergencePoint {
  generation: number;
  bestFitness: number;
  bestObjective: number;
  bestFeasibleObjective: number | null;
  averageFitness: number;
  feasibleCount: number;
}

export interface GeneticRunResult {
  plan: MealPlanCandidate | null;
  evaluation: PlanEvaluation | null;
  bestCandidateEvaluation: PlanEvaluation;
  history: ConvergencePoint[];
  generations: number;
  solveTimeMs: number;
  stopReason: 'MAX_GENERATIONS' | 'STAGNATION' | 'DEADLINE';
  seed: string;
}

function validateConfig(config: GeneticConfig) {
  const integers: Array<[string, number, number]> = [
    ['populationSize', config.populationSize, 2],
    ['maxGenerations', config.maxGenerations, 1],
    ['eliteCount', config.eliteCount, 0],
    ['tournamentSize', config.tournamentSize, 1],
    ['stagnationGenerations', config.stagnationGenerations, 1],
  ];
  for (const [name, value, minimum] of integers) {
    if (!Number.isInteger(value) || value < minimum) {
      throw new RangeError(`${name} must be an integer >= ${minimum}`);
    }
  }
  if (config.eliteCount >= config.populationSize) {
    throw new RangeError('eliteCount must be smaller than populationSize');
  }
  for (const [name, value] of [
    ['crossoverRate', config.crossoverRate],
    ['mutationRate', config.mutationRate],
    ['targetedMutationRate', config.targetedMutationRate],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(`${name} must be between 0 and 1`);
    }
  }
  if (!Number.isFinite(config.penaltyWeight) || config.penaltyWeight <= 0) {
    throw new RangeError('penaltyWeight must be positive');
  }
}

export function createGeneticContext(
  meals: readonly CandidateMeal[],
  profile: OptimizationProfile,
  rules: OptimizerRules,
  overrides: Partial<GeneticConfig> = {},
  fixed: readonly FixedAssignment[] = [],
): GeneticContext {
  const config = { ...DEFAULT_GENETIC_CONFIG, ...overrides };
  validateConfig(config);
  const categoryIndices = new Map<MealCategory, number[]>();
  for (const slot of rules.slots) {
    const indices = meals.flatMap((meal, index) => (meal.category === slot ? [index] : []));
    if (!indices.length) throw new RangeError(`No meal candidates for ${slot}`);
    categoryIndices.set(slot, indices);
  }
  return {
    meals,
    profile,
    rules,
    config,
    categoryIndices,
    fixedGenes: fixedMealIndices(fixed, meals, rules),
    chromosomeLength: rules.days * rules.slots.length,
  };
}

const slotForGene = (context: GeneticContext, geneIndex: number) =>
  context.rules.slots[geneIndex % context.rules.slots.length];

function randomFrom<T>(values: readonly T[], random: PRNG): T {
  return values[Math.floor(random() * values.length)];
}

export function decodeChromosome(
  chromosome: readonly number[],
  context: GeneticContext,
): MealPlanCandidate {
  if (chromosome.length !== context.chromosomeLength) {
    throw new RangeError(`Expected ${context.chromosomeLength} genes, got ${chromosome.length}`);
  }
  return {
    days: Array.from({ length: context.rules.days }, (_, dayIndex) => ({
      day: dayIndex + 1,
      items: context.rules.slots.map((slot, slotIndex) => {
        const geneIndex = dayIndex * context.rules.slots.length + slotIndex;
        const fixed = context.fixedGenes.get(geneIndex);
        if (fixed !== undefined && chromosome[geneIndex] !== fixed)
          throw new RangeError(`Gene ${geneIndex} differs from its fixed value`);
        const meal = context.meals[chromosome[geneIndex]];
        if (!meal) throw new RangeError(`Gene ${geneIndex} points outside the meal pool`);
        return { slot, meal };
      }),
    })),
  };
}

export function evaluateChromosome(
  chromosome: readonly number[],
  context: GeneticContext,
): GeneticIndividual {
  const evaluation = evaluatePlan(
    decodeChromosome(chromosome, context),
    context.profile,
    context.rules,
  );
  const violationMagnitude = evaluation.constraintViolations.reduce(
    (sum, violation) => sum + violation.magnitude,
    0,
  );
  const penalizedObjective =
    evaluation.objectiveValue + context.config.penaltyWeight * violationMagnitude;
  return {
    chromosome: [...chromosome],
    evaluation,
    violationMagnitude,
    fitness: 1 / (1 + penalizedObjective),
  };
}

/** Feasible first, then violation magnitude, then the shared objective Z. */
export function compareIndividuals(left: GeneticIndividual, right: GeneticIndividual): number {
  if (left.evaluation.feasible !== right.evaluation.feasible) {
    return left.evaluation.feasible ? -1 : 1;
  }
  if (!left.evaluation.feasible && left.violationMagnitude !== right.violationMagnitude) {
    return left.violationMagnitude - right.violationMagnitude;
  }
  return left.evaluation.objectiveValue - right.evaluation.objectiveValue;
}

export function tournamentSelect(
  population: readonly GeneticIndividual[],
  random: PRNG,
  tournamentSize: number,
): GeneticIndividual {
  let winner = randomFrom(population, random);
  for (let index = 1; index < tournamentSize; index += 1) {
    const challenger = randomFrom(population, random);
    if (compareIndividuals(challenger, winner) < 0) winner = challenger;
  }
  return winner;
}

export function uniformCrossover(
  left: readonly number[],
  right: readonly number[],
  random: PRNG,
  crossoverRate: number,
  fixedGenes?: ReadonlyMap<number, number>,
): [number[], number[]] {
  if (left.length !== right.length) throw new RangeError('Parents must have equal length');
  if (random() >= crossoverRate) return [[...left], [...right]];
  const first: number[] = [];
  const second: number[] = [];
  for (let index = 0; index < left.length; index += 1) {
    const fixed = fixedGenes?.get(index);
    if (fixed !== undefined) {
      first.push(fixed);
      second.push(fixed);
      continue;
    }
    if (random() < 0.5) {
      first.push(left[index]);
      second.push(right[index]);
    } else {
      first.push(right[index]);
      second.push(left[index]);
    }
  }
  return [first, second];
}

function worstCalorieDay(individual: GeneticIndividual, context: GeneticContext) {
  let worstDayIndex = 0;
  let largestError = -1;
  for (const totals of individual.evaluation.dailyTotals) {
    const error = Math.abs(totals.calories - context.profile.targetCalories);
    if (error > largestError) {
      largestError = error;
      worstDayIndex = totals.day - 1;
    }
  }
  return worstDayIndex;
}

export function mutateChromosome(
  chromosome: readonly number[],
  context: GeneticContext,
  random: PRNG,
  reference?: GeneticIndividual,
): number[] {
  const mutated = [...chromosome];
  for (let geneIndex = 0; geneIndex < mutated.length; geneIndex += 1) {
    if (context.fixedGenes.has(geneIndex) || random() >= context.config.mutationRate) continue;
    let targetIndex = geneIndex;
    if (reference && random() < context.config.targetedMutationRate) {
      const day = worstCalorieDay(reference, context);
      targetIndex =
        day * context.rules.slots.length + Math.floor(random() * context.rules.slots.length);
    }
    if (context.fixedGenes.has(targetIndex)) continue;
    const slot = slotForGene(context, targetIndex);
    mutated[targetIndex] = randomFrom(context.categoryIndices.get(slot)!, random);
  }
  return mutated;
}

function randomChromosome(context: GeneticContext, random: PRNG) {
  return Array.from({ length: context.chromosomeLength }, (_, geneIndex) => {
    const slot = slotForGene(context, geneIndex);
    return (
      context.fixedGenes.get(geneIndex) ?? randomFrom(context.categoryIndices.get(slot)!, random)
    );
  });
}

function heuristicChromosome(context: GeneticContext, variant: number) {
  const ranked = new Map<MealCategory, number[]>();
  for (const slot of context.rules.slots) {
    const target = context.profile.targetCalories * SLOT_CALORIE_SHARES[slot];
    ranked.set(
      slot,
      [...context.categoryIndices.get(slot)!].sort((left, right) => {
        const leftMeal = context.meals[left];
        const rightMeal = context.meals[right];
        return (
          Math.abs(leftMeal.calories - target) - Math.abs(rightMeal.calories - target) ||
          leftMeal.pricePln - rightMeal.pricePln ||
          leftMeal.id.localeCompare(rightMeal.id)
        );
      }),
    );
  }
  return Array.from({ length: context.chromosomeLength }, (_, geneIndex) => {
    const day = Math.floor(geneIndex / context.rules.slots.length);
    const slot = slotForGene(context, geneIndex);
    const candidates = ranked.get(slot)!;
    return (
      context.fixedGenes.get(geneIndex) ??
      candidates[(Math.floor(day / context.rules.maximumMealRepeats) + variant) % candidates.length]
    );
  });
}

function convergencePoint(generation: number, population: readonly GeneticIndividual[]) {
  const sorted = [...population].sort(compareIndividuals);
  const feasible = sorted.filter((individual) => individual.evaluation.feasible);
  return {
    generation,
    bestFitness: Math.max(...population.map((individual) => individual.fitness)),
    bestObjective: sorted[0].evaluation.objectiveValue,
    bestFeasibleObjective: feasible[0]?.evaluation.objectiveValue ?? null,
    averageFitness:
      population.reduce((sum, individual) => sum + individual.fitness, 0) / population.length,
    feasibleCount: feasible.length,
  } satisfies ConvergencePoint;
}

export function runGeneticAlgorithm(context: GeneticContext): GeneticRunResult {
  const startedAt = performance.now();
  const random = seedrandom(context.config.seed);
  const seededCount = Math.max(1, Math.ceil(context.config.populationSize * 0.1));
  let population = Array.from({ length: context.config.populationSize }, (_, index) =>
    evaluateChromosome(
      index < seededCount ? heuristicChromosome(context, index) : randomChromosome(context, random),
      context,
    ),
  );
  population.sort(compareIndividuals);
  let best = population[0];
  let stagnation = 0;
  let generation = 0;
  let stopReason: GeneticRunResult['stopReason'] = 'MAX_GENERATIONS';
  const history = [convergencePoint(0, population)];

  while (generation < context.config.maxGenerations) {
    if (
      context.config.timeLimitMs !== undefined &&
      performance.now() - startedAt >= context.config.timeLimitMs
    ) {
      stopReason = 'DEADLINE';
      break;
    }
    if (stagnation >= context.config.stagnationGenerations) {
      stopReason = 'STAGNATION';
      break;
    }
    const next = population.slice(0, context.config.eliteCount);
    while (next.length < context.config.populationSize) {
      const left = tournamentSelect(population, random, context.config.tournamentSize);
      const right = tournamentSelect(population, random, context.config.tournamentSize);
      const children = uniformCrossover(
        left.chromosome,
        right.chromosome,
        random,
        context.config.crossoverRate,
        context.fixedGenes,
      );
      for (const child of children) {
        if (next.length >= context.config.populationSize) break;
        next.push(evaluateChromosome(mutateChromosome(child, context, random, left), context));
      }
    }
    population = next.sort(compareIndividuals);
    generation += 1;
    history.push(convergencePoint(generation, population));
    if (compareIndividuals(population[0], best) < 0) {
      best = population[0];
      stagnation = 0;
    } else {
      stagnation += 1;
    }
  }

  const plan = best.evaluation.feasible ? decodeChromosome(best.chromosome, context) : null;
  return {
    plan,
    evaluation: plan ? best.evaluation : null,
    bestCandidateEvaluation: best.evaluation,
    history,
    generations: generation,
    solveTimeMs: performance.now() - startedAt,
    stopReason,
    seed: context.config.seed,
  };
}

export function convergenceHistoryToCsv(history: readonly ConvergencePoint[]) {
  return [
    'generation,bestObjective,bestFeasibleObjective,averageFitness,feasibleCount,bestFitness',
    ...history.map((point) =>
      [
        point.generation,
        point.bestObjective,
        point.bestFeasibleObjective ?? '',
        point.averageFitness,
        point.feasibleCount,
        point.bestFitness,
      ].join(','),
    ),
  ].join('\n');
}
