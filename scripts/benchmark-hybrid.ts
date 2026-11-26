import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { benchmarkEnvironment } from '../services/recommendations-service/src/benchmark/environment.ts';
import {
  HYBRID_BUDGET,
  solveHybrid,
  solverBudget,
} from '../services/recommendations-service/src/benchmark/hybrid.ts';
import {
  benchmarkSolverInput,
  generateBenchmarkInstance,
} from '../services/recommendations-service/src/benchmark/instances.ts';
import { OPTIMIZER_DEFAULTS } from '../services/recommendations-service/src/config/optimizer-defaults.ts';
import { evaluatePlan } from '../services/recommendations-service/src/evaluation/evaluate-plan.ts';
import { GeneticOptimizer } from '../services/recommendations-service/src/optimizers/genetic.ts';
import { GreedyOptimizer } from '../services/recommendations-service/src/optimizers/greedy.ts';
import { MilpOptimizer } from '../services/recommendations-service/src/optimizers/milp.ts';
import type { OptimizerResult } from '../services/recommendations-service/src/optimizers/types.ts';

const protocol = {
  masterSeed: 'nutriplan-i041-v1',
  scenarios: ['S1', 'S2', 'S6', 'S8', 'S10'],
  variants: ['GREEDY', 'MILP', 'GENETIC', 'HYBRID'],
  instancesPerScenario: 2,
  warmup: 'S3 evaluation: one run of each variant, excluded from CSV',
  split: 'evaluation',
  pool: 'full hard-filtered menu',
  budget: HYBRID_BUDGET,
  configurationId: OPTIMIZER_DEFAULTS.configurationId,
} as const;

const columns = [
  'scenario',
  'instance',
  'input_hash',
  'seed',
  'variant',
  'status',
  'z',
  'wall_ms',
  'ga_status',
  'ga_wall_ms',
  'cutoff',
  'exact_status',
  'exact_z',
  'exact_wall_ms',
  'exact_native_limit_ms',
  'control_status',
  'control_z',
  'control_wall_ms',
];

const genetic = new GeneticOptimizer({ config: OPTIMIZER_DEFAULTS.genetic });
const milp = new MilpOptimizer();
const greedy = new GreedyOptimizer();
const solvers = { GENETIC: genetic, MILP: milp, GREEDY: greedy };

function objective(
  result: OptimizerResult,
  { profile, rules }: ReturnType<typeof benchmarkSolverInput>,
) {
  if (!result.plan && !result.feasible) return null;
  const evaluation = result.plan && evaluatePlan(result.plan, profile, rules);
  if (!result.feasible || !evaluation || !evaluation.feasible) {
    throw new Error(`${result.algorithm} returned an invalid feasible plan`);
  }
  return evaluation.objectiveValue;
}

async function measure(
  scenarioId: Parameters<typeof generateBenchmarkInstance>[0]['scenarioId'],
  instanceIndex: number,
) {
  const instance = generateBenchmarkInstance({ scenarioId, instanceIndex, ...protocol });
  const input = benchmarkSolverInput(instance);
  const { profile, mealPool, rules } = input;
  const seed = `${instance.id}-i041`;
  const options = { rules, seed };
  const startIndex =
    (protocol.scenarios.findIndex((scenario) => scenario === scenarioId) *
      protocol.instancesPerScenario +
      instanceIndex +
      protocol.variants.length) %
    protocol.variants.length;
  const variants = [
    ...protocol.variants.slice(startIndex),
    ...protocol.variants.slice(0, startIndex),
  ];
  const rows: string[] = [];

  for (const variant of variants) {
    const start = performance.now();
    const hybrid = variant === 'HYBRID' ? await solveHybrid(input, seed, genetic, milp) : null;
    const result =
      hybrid?.result ??
      (variant !== 'HYBRID'
        ? await solvers[variant].solve(profile, mealPool, {
            ...options,
            ...solverBudget(HYBRID_BUDGET.totalMs),
          })
        : null);
    if (!result) throw new Error('Hybrid returned no result');
    const wallMs = performance.now() - start;

    // Paired control for the exact stage, using its identical remaining budget without the cutoff.
    // Run this outside the hybrid's timed application path.
    const controlStart = performance.now();
    const control =
      hybrid && hybrid.cutoff !== null && hybrid.milpBudget
        ? await milp.solve(profile, mealPool, { ...options, ...hybrid.milpBudget })
        : null;
    const controlWallMs = control ? performance.now() - controlStart : null;
    rows.push(
      [
        scenarioId,
        instance.id,
        instance.dataHash,
        seed,
        variant,
        result.status,
        objective(result, input),
        wallMs,
        hybrid?.ga.status,
        hybrid?.gaWallMs,
        hybrid?.cutoff,
        hybrid?.exact?.status,
        hybrid?.exact && objective(hybrid.exact, input),
        hybrid?.milpWallMs,
        hybrid?.milpBudget?.timeLimitMs,
        control?.status,
        control && objective(control, input),
        controlWallMs,
      ].join(','),
    );
  }
  return rows;
}

async function main() {
  if (!process.argv[2] || process.argv.length !== 3) {
    throw new Error('Usage: npm run benchmark:hybrid -- <new output directory>');
  }
  const directory = path.resolve(process.argv[2]);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const environment = await benchmarkEnvironment(root);
  await mkdir(path.dirname(directory), { recursive: true });
  await mkdir(directory);
  await writeFile(
    path.join(directory, 'environment.json'),
    `${JSON.stringify({ environment, protocol }, null, 2)}\n`,
  );
  await measure('S3', 0);
  const rows: string[] = [];
  for (const scenario of protocol.scenarios) {
    for (let instance = 0; instance < protocol.instancesPerScenario; instance += 1) {
      rows.push(...(await measure(scenario, instance)));
    }
    console.log(`${scenario}: ${rows.length} rows`);
  }
  await writeFile(
    path.join(directory, 'results.csv'),
    `${[columns.join(','), ...rows].join('\n')}\n`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
