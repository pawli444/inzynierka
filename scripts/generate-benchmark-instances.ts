import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  generateBenchmarkSuite,
  INSTANCE_GENERATOR_VERSION,
} from '../services/recommendations-service/src/benchmark/instances.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      split: { type: 'string', default: 'evaluation' },
      instances: { type: 'string', default: '5' },
      seed: { type: 'string', default: 'nutriplan-benchmark-v1' },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(
      'npm run benchmark:instances -- --split tuning|evaluation --instances 5 --seed <seed> --out <file.json>',
    );
    console.log(
      'Creates S1–S10 with at least five instances each. Existing output files are preserved.',
    );
    return;
  }
  if (values.split !== 'tuning' && values.split !== 'evaluation') {
    throw new Error('--split must be tuning or evaluation');
  }
  const instances = generateBenchmarkSuite({
    split: values.split,
    instancesPerScenario: Number(values.instances),
    masterSeed: values.seed,
  });
  const out = values.out ?? `benchmarks/instances/${values.split}.json`;
  const bundle = {
    schemaVersion: 1,
    generatorVersion: INSTANCE_GENERATOR_VERSION,
    split: values.split,
    masterSeed: values.seed,
    instances,
  };
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, `${JSON.stringify(bundle, null, 2)}\n`, { flag: 'wx' });
  console.log(
    `Validated ${instances.length} instances (${instances.filter((entry) => entry.feasibility.kind === 'WITNESS').length} feasible, ${instances.filter((entry) => entry.feasibility.kind === 'BUDGET_LOWER_BOUND').length} infeasible). Saved ${out}`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
