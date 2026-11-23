import { ServiceUnavailableError } from '@nutriplan/common';

type Waiter = { resolve: () => void; timer: ReturnType<typeof setTimeout> };
const busy = () =>
  new ServiceUnavailableError('Generowanie planów jest zajęte. Spróbuj ponownie za chwilę.');

/** Per-process FIFO admission to CPU-bound work, with bounded capacity and wait time. */
export class GenerationQueue {
  #active = 0;
  readonly #waiting: Waiter[] = [];

  constructor(
    readonly concurrency: number,
    readonly maxQueued: number,
  ) {
    if (
      !Number.isSafeInteger(concurrency) ||
      concurrency < 1 ||
      !Number.isSafeInteger(maxQueued) ||
      maxQueued < 0
    )
      throw new RangeError('Invalid generation queue capacity');
  }

  async run<T>(work: () => Promise<T>, waitMs: number): Promise<T> {
    if (!Number.isFinite(waitMs) || waitMs <= 0) throw busy();
    if (this.#active < this.concurrency) this.#active++;
    else {
      if (this.#waiting.length >= this.maxQueued) throw busy();
      await new Promise<void>((resolve, reject) => {
        const waiter: Waiter = {
          resolve,
          timer: setTimeout(() => {
            const index = this.#waiting.indexOf(waiter);
            if (index < 0) return;
            this.#waiting.splice(index, 1);
            reject(busy());
          }, waitMs),
        };
        this.#waiting.push(waiter);
      });
    }
    try {
      return await work();
    } finally {
      const next = this.#waiting.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve();
      } else this.#active--;
    }
  }
}
