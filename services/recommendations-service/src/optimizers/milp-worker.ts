import { Worker } from 'node:worker_threads';
import type { LP, Options, Result } from 'glpk.js/node';

const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');
  (async () => {
    if (workerData.startupDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, workerData.startupDelayMs));
    }
    const { default: createGlpk } = await import('glpk.js/node');
    const glpk = await createGlpk();
    const result = glpk.solve(workerData.problem, workerData.options);
    parentPort.postMessage({ ok: true, result });
  })().catch((error) => {
    parentPort.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  });
`;

interface WorkerMessage {
  ok: boolean;
  result?: Result;
  error?: string;
}

export interface WorkerSolveOutcome {
  result: Result | null;
  watchdogTimedOut: boolean;
}

export interface WorkerRunOptions {
  hardTimeoutMs: number;
  /** Test hook used to prove watchdog and event-loop behaviour. */
  startupDelayMs?: number;
}

export function solveMilpInWorker(
  problem: LP,
  solverOptions: Options,
  runOptions: WorkerRunOptions,
): Promise<WorkerSolveOutcome> {
  if (!Number.isFinite(runOptions.hardTimeoutMs) || runOptions.hardTimeoutMs <= 0) {
    throw new RangeError('hardTimeoutMs must be positive');
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        problem,
        options: solverOptions,
        startupDelayMs: runOptions.startupDelayMs ?? 0,
      },
    });
    let settled = false;
    const finish = (outcome: WorkerSolveOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(outcome);
    };
    const timer = setTimeout(
      () => finish({ result: null, watchdogTimedOut: true }),
      runOptions.hardTimeoutMs,
    );
    worker.once('message', (message: WorkerMessage) => {
      if (!message.ok || !message.result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        reject(new Error(message.error ?? 'MILP worker failed without an error message'));
        return;
      }
      finish({ result: message.result, watchdogTimedOut: false });
    });
    worker.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    worker.once('exit', (code) => {
      if (settled || code === 0) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`MILP worker exited with code ${code}`));
    });
  });
}
