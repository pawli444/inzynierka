import { jest } from '@jest/globals';
import { mealFactory, profileFactory } from '@nutriplan/testing';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';

let input: unknown;
const postMessage = jest.fn();
let port: { postMessage: typeof postMessage } | null;
jest.unstable_mockModule('node:worker_threads', () => ({ parentPort: port, workerData: input }));
beforeEach(() => {
  jest.resetModules();
  postMessage.mockClear();
  port = { postMessage };
  input = undefined;
});
it('executes the GA core and sends a real feasible result through the worker protocol', async () => {
  input = {
    meals: [mealFactory({ category: 'BREAKFAST' })],
    profile: {
      ...profileFactory(),
      targetCalories: 400,
      targetProteinG: 20,
      targetCarbsG: 50,
      targetFatG: 10,
    },
    rules: { ...DEFAULT_OPTIMIZER_RULES, days: 1, slots: ['BREAKFAST'] },
    config: { populationSize: 2, eliteCount: 1, maxGenerations: 1 },
  };
  await import('../src/optimizers/genetic-worker.ts');
  expect(postMessage).toHaveBeenCalledWith({
    ok: true,
    result: expect.objectContaining({
      plan: expect.any(Object),
      evaluation: expect.objectContaining({ feasible: true }),
    }),
  });
});
it('serializes a failed input as an error response', async () => {
  await import('../src/optimizers/genetic-worker.ts');
  expect(postMessage).toHaveBeenCalledWith({ ok: false, error: expect.any(String) });
});
it('serializes non-Error failures and tolerates a detached worker port', async () => {
  input = {
    get meals() {
      throw 'Rejected serialized input';
    },
  };
  await import('../src/optimizers/genetic-worker.ts');
  expect(postMessage).toHaveBeenCalledWith({ ok: false, error: 'Rejected serialized input' });
  jest.resetModules();
  port = null;
  await expect(import('../src/optimizers/genetic-worker.ts')).resolves.toBeDefined();
});
