import { parentPort, workerData } from 'node:worker_threads';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import { createGeneticContext, runGeneticAlgorithm, type GeneticConfig } from './genetic-core.ts';

interface GeneticWorkerData {
  meals: CandidateMeal[];
  profile: OptimizationProfile;
  rules: OptimizerRules;
  config: Partial<GeneticConfig>;
}

try {
  const input = workerData as GeneticWorkerData;
  const context = createGeneticContext(input.meals, input.profile, input.rules, input.config);
  parentPort?.postMessage({ ok: true, result: runGeneticAlgorithm(context) });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
