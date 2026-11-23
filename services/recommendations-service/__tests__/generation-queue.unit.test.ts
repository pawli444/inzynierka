import { jest } from '@jest/globals';
import { GenerationQueue } from '../src/plans/generation-queue.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('runs at most two jobs and admits waiting work in FIFO order', async () => {
  const queue = new GenerationQueue(2, 3);
  const gates = Array.from({ length: 5 }, deferred);
  const starts: number[] = [];
  let active = 0,
    peak = 0;
  const jobs = gates.map((gate, index) =>
    queue.run(async () => {
      starts.push(index);
      peak = Math.max(peak, ++active);
      await gate.promise;
      active--;
      return index;
    }, 1000),
  );
  expect(starts).toEqual([0, 1]);
  gates[0].resolve();
  await jobs[0];
  expect(starts).toEqual([0, 1, 2]);
  gates[1].resolve();
  await jobs[1];
  expect(starts).toEqual([0, 1, 2, 3]);
  gates[2].resolve();
  await jobs[2];
  expect(starts).toEqual([0, 1, 2, 3, 4]);
  gates[3].resolve();
  gates[4].resolve();
  expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4]);
  expect(peak).toBe(2);
});

it('rejects excess work with 503 and releases a slot after a solver failure', async () => {
  const queue = new GenerationQueue(1, 1);
  const gate = deferred();
  const first = queue.run(async () => {
    await gate.promise;
    throw new Error('solver failed');
  }, 1000);
  const rejected = expect(first).rejects.toThrow('solver failed');
  const second = queue.run(async () => 'next', 1000);
  let extraRan = false;
  await expect(
    queue.run(async () => {
      extraRan = true;
    }, 1000),
  ).rejects.toMatchObject({ statusCode: 503 });
  gate.resolve();
  await rejected;
  await expect(second).resolves.toBe('next');
  expect(extraRan).toBe(false);
  await expect(queue.run(async () => 'reusable', 1000)).resolves.toBe('reusable');
});

it('removes expired waiters without running them or losing queue capacity', async () => {
  jest.useFakeTimers();
  try {
    const queue = new GenerationQueue(1, 1),
      gate = deferred();
    const active = queue.run(() => gate.promise, 1000);
    let expiredRan = false;
    const expired = queue.run(async () => {
      expiredRan = true;
    }, 50);
    const rejected = expect(expired).rejects.toMatchObject({ statusCode: 503 });
    await jest.advanceTimersByTimeAsync(51);
    await rejected;
    const next = queue.run(async () => 'next', 1000);
    gate.resolve();
    await active;
    await expect(next).resolves.toBe('next');
    expect(expiredRan).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

it('does not start work when the request has no remaining queue budget', async () => {
  let ran = false;
  await expect(
    new GenerationQueue(2, 8).run(async () => {
      ran = true;
    }, 0),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(ran).toBe(false);
});
