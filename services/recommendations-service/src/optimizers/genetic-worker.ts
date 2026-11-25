import { parentPort, workerData } from 'node:worker_threads';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { createGeneticContext, runGeneticAlgorithm, type GeneticConfig } from './genetic-core.ts';
import type { FixedAssignment } from './types.ts';

interface GeneticWorkerData {
  meals: CandidateMeal[];
  profile: OptimizationProfile;
  rules: OptimizerRules;
  config: Partial<GeneticConfig>;
  fixedAssignments?: FixedAssignment[];
}

try {
  const input = workerData as GeneticWorkerData;
  const context = createGeneticContext(
    input.meals,
    input.profile,
    input.rules,
    input.config,
    input.fixedAssignments,
  );
  parentPort?.postMessage({ ok: true, result: runGeneticAlgorithm(context) });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
