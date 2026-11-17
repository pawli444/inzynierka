import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { mealFactory, profileFactory } from '@nutriplan/testing';
import { DEFAULT_OPTIMIZER_RULES } from '../src/evaluation/config.ts';
import { createGeneticContext, runGeneticAlgorithm } from '../src/optimizers/genetic-core.ts';

let dispatch: (worker: ControlledWorker) => void = () => {};
class ControlledWorker extends EventEmitter {
  static instances: ControlledWorker[] = [];
  terminate = jest.fn(async () => 0);
  constructor() {
    super();
    ControlledWorker.instances.push(this);
    const action = dispatch;
    queueMicrotask(() => action(this));
  }
}
jest.unstable_mockModule('node:worker_threads', () => ({ Worker: ControlledWorker }));
const { GeneticOptimizer } = await import('../src/optimizers/genetic.ts');
const { solveMilpInWorker } = await import('../src/optimizers/milp-worker.ts');
const rules = { ...DEFAULT_OPTIMIZER_RULES, days: 1, slots: ['BREAKFAST'] as const };
const profile = {
  ...profileFactory(),
  targetCalories: 400,
  targetProteinG: 20,
  targetCarbsG: 50,
  targetFatG: 10,
};
const meals = [mealFactory({ id: 'safe', category: 'BREAKFAST' })];
const run = () =>
  runGeneticAlgorithm(
    createGeneticContext(meals, profile, rules, {
      populationSize: 2,
      eliteCount: 1,
      maxGenerations: 1,
    }),
  );
const solve = () =>
  new GeneticOptimizer().solve(profile, meals, { rules, timeLimitMs: 1000, hardTimeoutMs: 20 });
beforeEach(() => {
  dispatch = () => {};
  ControlledWorker.instances = [];
});

it.each([undefined, 'Rejected worker input'])(
  'returns ERROR for an explicit GA worker failure (%s)',
  async (error) => {
    dispatch = (worker) => worker.emit('message', { ok: false, error });
    expect(await solve()).toMatchObject({ status: 'ERROR', plan: null, feasible: false });
  },
);
it('keeps an error event and a watchdog from being mistaken for a feasible GA plan', async () => {
  dispatch = (worker) => worker.emit('error', new Error('Worker crashed'));
  expect(await solve()).toMatchObject({ status: 'ERROR', message: 'Worker crashed' });
  dispatch = () => {};
  expect(await solve()).toMatchObject({ status: 'TIMEOUT', plan: null });
  expect(
    ControlledWorker.instances.every((worker) => worker.terminate.mock.calls.length === 1),
  ).toBe(true);
});
it.each(['DEADLINE', 'STAGNATION'] as const)(
  'preserves an unsuccessful GA stop reason: %s',
  async (stopReason) => {
    dispatch = (worker) =>
      worker.emit('message', { ok: true, result: { ...run(), plan: null, stopReason } });
    expect(await solve()).toMatchObject({
      status: stopReason === 'DEADLINE' ? 'TIMEOUT' : 'NO_FEASIBLE_PLAN',
      plan: null,
      diagnostics: { stopReason },
    });
  },
);
it('independently rejects a worker candidate containing an excluded allergen', async () => {
  const result = structuredClone(run());
  result.plan!.days[0].items[0].meal.allergenCodes = ['MILK'];
  dispatch = (worker) => worker.emit('message', { ok: true, result });
  const actual = await new GeneticOptimizer().solve(
    { ...profile, excludedAllergens: ['MILK'] },
    meals,
    { rules, hardTimeoutMs: 100 },
  );
  expect(actual).toMatchObject({ status: 'NO_FEASIBLE_PLAN', plan: null, feasible: false });
  expect(actual.evaluation?.constraintViolations.some((v) => v.constraint === 'C6')).toBe(true);
});
it('settles a GA worker only once when an error follows its valid result', async () => {
  dispatch = (worker) => {
    worker.emit('message', { ok: true, result: run() });
    worker.emit('error', new Error('Late error'));
  };
  expect(await solve()).toMatchObject({ status: 'FEASIBLE', feasible: true });
  expect(ControlledWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
});

const lp = { name: 'protocol', objective: { direction: 1, name: 'cost', vars: [] }, subjectTo: [] };
const milp = () => solveMilpInWorker(lp, {}, { hardTimeoutMs: 20 });
it.each([0, -1, NaN, Infinity])('rejects an invalid MILP worker watchdog %s', (hardTimeoutMs) => {
  expect(() => solveMilpInWorker(lp, {}, { hardTimeoutMs })).toThrow(RangeError);
});
it.each([undefined, 'Invalid MILP model'])(
  'rejects a failed MILP worker response (%s)',
  async (error) => {
    dispatch = (worker) => worker.emit('message', { ok: false, error });
    await expect(milp()).rejects.toThrow(error ?? 'without an error message');
  },
);
it('reports a MILP runtime error and ignores the subsequent nonzero exit', async () => {
  dispatch = (worker) => {
    worker.emit('error', new Error('Runtime failure'));
    worker.emit('exit', 9);
  };
  await expect(milp()).rejects.toThrow('Runtime failure');
});
it('rejects a MILP worker exit before any result', async () => {
  dispatch = (worker) => worker.emit('exit', 7);
  await expect(milp()).rejects.toThrow('exited with code 7');
});
it('does not invent a result for a clean MILP exit without a response', async () => {
  dispatch = (worker) => worker.emit('exit', 0);
  await expect(milp()).resolves.toEqual({ result: null, watchdogTimedOut: true });
});
it('returns the first MILP result and clears its watchdog', async () => {
  const result = { name: 'protocol', time: 0, result: { status: 5, vars: {}, z: 0 } };
  dispatch = (worker) => {
    worker.emit('message', { ok: true, result });
    worker.emit('exit', 0);
  };
  await expect(milp()).resolves.toEqual({ result, watchdogTimedOut: false });
  expect(ControlledWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
});
