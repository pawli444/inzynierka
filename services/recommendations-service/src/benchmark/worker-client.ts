import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import type { CandidateMeal, OptimizationProfile } from '../domain/types.ts';
import type { GeneticConfig } from '../optimizers/genetic-core.ts';
import type { OptimizerName, OptimizerOptions, OptimizerResult } from '../optimizers/types.ts';

export interface TimedOptimizerResult {
  result: OptimizerResult;
  solveTimeMs: number;
  transportTimeMs: number;
  workerLost: boolean;
}

export interface BenchmarkWorker {
  solve(
    profile: OptimizationProfile,
    meals: CandidateMeal[],
    options: OptimizerOptions,
  ): Promise<TimedOptimizerResult>;
  close(): Promise<void>;
}

export async function createBenchmarkWorker(
  algorithm: OptimizerName,
  genetic: GeneticConfig,
): Promise<BenchmarkWorker> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    workerData: { algorithm, genetic },
    execArgv: ['--import', 'tsx'],
  });
  let dead = false;
  let sequence = 0;
  // Register before startup; an early exit must never leave an unresolved request.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Benchmark worker startup timed out')), 15_000);
    const onMessage = (message: { ready?: boolean; startupError?: string }) => {
      if (message.ready) finish();
      else if (message.startupError) finish(new Error(message.startupError));
    };
    const onError = (error: Error) => finish(error);
    const onExit = (code: number) =>
      finish(new Error(`Benchmark worker exited during startup (${code})`));
    const finish = (error?: Error) => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      if (error) {
        dead = true;
        void worker.terminate();
        reject(error);
      } else resolve();
    };
    worker.on('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);
  });
  // Keep errors between requests handled; an exited worker is replaced by the runner.
  worker.on('error', () => {
    dead = true;
  });
  worker.on('exit', () => {
    dead = true;
  });
  return {
    solve(profile, meals, options) {
      if (dead) return Promise.reject(new Error('Benchmark worker is unavailable'));
      const id = ++sequence;
      const started = performance.now();
      return new Promise<TimedOptimizerResult>((resolve) => {
        let settled = false;
        const finish = (outcome: Omit<TimedOptimizerResult, 'transportTimeMs'>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          worker.off('message', onMessage);
          worker.off('error', onError);
          worker.off('exit', onExit);
          if (outcome.workerLost) {
            dead = true;
            void worker.terminate();
          }
          resolve({ ...outcome, transportTimeMs: performance.now() - started });
        };
        const failure = (status: 'TIMEOUT' | 'ERROR', message: string) => {
          const solveTimeMs = performance.now() - started;
          finish({
            workerLost: true,
            solveTimeMs,
            result: {
              algorithm,
              status,
              plan: null,
              feasible: false,
              evaluation: null,
              solveTimeMs,
              message,
            },
          });
        };
        const onMessage = (message: {
          id: number;
          result: OptimizerResult;
          solveTimeMs: number;
        }) => {
          if (message.id === id)
            finish({ result: message.result, solveTimeMs: message.solveTimeMs, workerLost: false });
        };
        const onError = (error: Error) => failure('ERROR', error.message);
        const onExit = (code: number) => failure('ERROR', `Benchmark worker exited (${code})`);
        const timer = setTimeout(
          () => failure('TIMEOUT', 'Benchmark watchdog expired; no candidate recovered'),
          options.hardTimeoutMs ?? 11_000,
        );
        worker.on('message', onMessage);
        worker.once('error', onError);
        worker.once('exit', onExit);
        try {
          worker.postMessage({ id, profile, mealPool: meals, options });
        } catch (error) {
          failure('ERROR', error instanceof Error ? error.message : String(error));
        }
      });
    },
    async close() {
      dead = true;
      await worker.terminate();
    },
  };
}
