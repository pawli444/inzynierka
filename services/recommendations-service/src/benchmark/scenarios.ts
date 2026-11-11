import { OPTIMIZER_DEFAULTS } from '../config/optimizer-defaults.ts';

export const BENCHMARK_SCENARIOS = [
  { id: 'S1', goal: 'WEIGHT_LOSS', calories: 1600, menuSize: 100 },
  { id: 'S2', goal: 'WEIGHT_LOSS', calories: 1600, menuSize: 300 },
  { id: 'S3', goal: 'MAINTENANCE', calories: 2200, menuSize: 100 },
  { id: 'S4', goal: 'MAINTENANCE', calories: 2200, menuSize: 300, budgetGrosze: 35_000 },
  { id: 'S5', goal: 'MUSCLE_GAIN', calories: 3200, menuSize: 300 },
  {
    id: 'S6',
    goal: 'WEIGHT_LOSS',
    calories: 1600,
    menuSize: 300,
    excludedAllergens: ['GLUTEN', 'MILK', 'NUTS'],
  },
  {
    id: 'S7',
    goal: 'MUSCLE_GAIN',
    calories: 3200,
    menuSize: 300,
    requiredDietTags: ['VEGETARIAN'],
  },
  {
    id: 'S8',
    goal: 'MAINTENANCE',
    calories: 2200,
    menuSize: 50,
    budgetGrosze: 25_000,
    minimumPriceGrosze: 800,
  },
  { id: 'S9', goal: 'MAINTENANCE', calories: 2200, menuSize: 500 },
  { id: 'S10', goal: 'MUSCLE_GAIN', calories: 3500, menuSize: 300, calorieTolerance: 0.03 },
] as const;

export type BenchmarkScenarioId = (typeof BENCHMARK_SCENARIOS)[number]['id'];
export type BenchmarkSplit = 'tuning' | 'evaluation';

export function getBenchmarkScenario(id: BenchmarkScenarioId) {
  const scenario = BENCHMARK_SCENARIOS.find((entry) => entry.id === id);
  if (!scenario) throw new RangeError(`Unknown benchmark scenario: ${id}`);
  return {
    budgetGrosze: 70_000,
    minimumPriceGrosze: 600,
    calorieTolerance: OPTIMIZER_DEFAULTS.rules.calorieTolerance,
    excludedAllergens: [] as readonly string[],
    requiredDietTags: [] as readonly string[],
    ...scenario,
  };
}
