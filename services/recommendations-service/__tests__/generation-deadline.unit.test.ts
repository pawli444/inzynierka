import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { generatePlan } from '../src/plans/generate.ts';
import { MEAL_SLOTS } from '../src/domain/types.ts';
import type { PrismaClient } from '../src/generated/prisma/client.ts';

function fixture(onVersion = () => {}) {
  const meals = MEAL_SLOTS.flatMap((category) =>
    Array.from({ length: 4 }, () => ({
      id: randomUUID(),
      name: 'Fixture',
      category,
      pricePln: 1000,
      calories: 400,
      proteinG: 20,
      carbsG: 50,
      fatG: 10,
      allergens: [],
      dietTags: [],
      ingredients: [],
      version: 1,
      isAvailable: true,
    })),
  );
  return {
    db: {} as PrismaClient,
    config: { serviceToken: 'fixture', usersUrl: 'http://users.test', menuUrl: 'http://menu.test' },
    fetchImpl: (async (resource: string | URL | Request) => {
      const path = new URL(String(resource)).pathname;
      if (path.endsWith('/nutrition-profile'))
        return Response.json({
          data: {
            targetCalories: 2000,
            targetProteinG: 100,
            targetCarbsG: 250,
            targetFatG: 50,
            weeklyBudgetPln: 70000,
            profileVersion: 1,
            mealsPerDay: 5,
            restrictions: [],
          },
        });
      if (path.endsWith('/version')) {
        onVersion();
        return Response.json({ menuVersion: 1 });
      }
      return Response.json({ menuVersion: 1, meals });
    }) as typeof fetch,
  };
}
const input = () => ({ userId: randomUUID(), role: 'CLIENT' as const, weekStart: '2026-12-01' });

it('consumes the same HTTP deadline while work waits instead of granting a fresh solver budget', async () => {
  let clock = 1000,
    release!: () => void,
    entered!: () => void;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstPair = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const sentinel = new Error('Stop before persistence');
  const budgets: number[] = [];
  try {
    const dependencies = fixture();
    const results = Promise.allSettled(
      Array.from({ length: 4 }, () =>
        generatePlan(
          {
            ...dependencies,
            optimize: async (_profile, _pool, options) => {
              budgets.push(options!.totalTimeLimitMs!);
              if (budgets.length === 2) entered();
              await gate;
              throw sentinel;
            },
          },
          input(),
        ),
      ),
    );
    await firstPair;
    await new Promise((resolve) => setImmediate(resolve));
    clock += 1500;
    release();
    const outcomes = await results;
    expect(budgets).toEqual([7250, 7250, 5750, 5750]);
    expect(
      outcomes.every((result) => result.status === 'rejected' && result.reason === sentinel),
    ).toBe(true);
  } finally {
    release();
    now.mockRestore();
  }
});

it('returns 504 rather than queue overload when preparation has exhausted the persistence reserve', async () => {
  let clock = 1000;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  let solverRan = false;
  try {
    await expect(
      generatePlan(
        {
          ...fixture(() => {
            clock = 8400;
          }),
          optimize: async () => {
            solverRan = true;
            throw new Error('Must not run');
          },
        },
        input(),
      ),
    ).rejects.toMatchObject({ statusCode: 504, code: 'OPTIMIZER_TIMEOUT' });
    expect(solverRan).toBe(false);
  } finally {
    now.mockRestore();
  }
});
