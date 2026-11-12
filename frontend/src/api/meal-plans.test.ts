import { beforeEach, expect, it, vi } from 'vitest';
import { getPlanBundle, firstDeliveryDate, generateMealPlan } from './meal-plans';
import { mealPlanFixture } from '../test/meal-plan-fixture';
import { api } from './http';
vi.mock('./http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
});
function mocked(plan = mealPlanFixture().plan, explanation = mealPlanFixture().explanation) {
  vi.mocked(api.get).mockImplementation(async (path) => ({
    data: { data: String(path).endsWith('/explanation') ? { deterministic: explanation } : plan },
  }));
}
it('loads the stored snapshot plus its independent evaluation and decodes Prisma decimal strings', async () => {
  const bundle = mealPlanFixture();
  mocked(
    JSON.parse(
      JSON.stringify(bundle.plan, (key, value) =>
        ['proteinG', 'carbsG', 'fatG'].includes(key) ? String(value) : value,
      ),
    ),
  );
  const result = await getPlanBundle(bundle.plan.id);
  expect(result).toEqual(bundle);
  expect(api.get).toHaveBeenCalledTimes(2);
});
it('rejects false feasibility, missing days/slots and mismatched totals instead of allowing checkout', async () => {
  const baseline = mealPlanFixture();
  for (const change of [
    (bundle: PlanLike) => {
      bundle.plan.feasible = false;
    },
    (bundle: PlanLike) => {
      bundle.explanation.feasible = false;
    },
    (bundle: PlanLike) => {
      bundle.plan.days.pop();
    },
    (bundle: PlanLike) => {
      bundle.plan.days[0].items.pop();
    },
    (bundle: PlanLike) => {
      bundle.plan.days[0].items[0].slot = bundle.plan.days[0].items[1].slot;
    },
    (bundle: PlanLike) => {
      bundle.plan.days[0].items[0].calories++;
    },
    (bundle: PlanLike) => {
      bundle.explanation.totalCostPln++;
    },
    (bundle: PlanLike) => {
      bundle.explanation.weeklyBudgetPln = 1;
    },
  ]) {
    const bundle: PlanLike = structuredClone(baseline);
    change(bundle);
    mocked(bundle.plan as typeof baseline.plan, bundle.explanation as typeof baseline.explanation);
    await expect(getPlanBundle(baseline.plan.id)).rejects.toThrow();
  }
});
type PlanLike = Omit<ReturnType<typeof mealPlanFixture>, 'plan' | 'explanation'> & {
  plan: Omit<ReturnType<typeof mealPlanFixture>['plan'], 'feasible'> & { feasible: boolean };
  explanation: Omit<ReturnType<typeof mealPlanFixture>['explanation'], 'feasible'> & {
    feasible: boolean;
  };
};
it('sends only the requested date and refuses a response for another week', async () => {
  const bundle = mealPlanFixture();
  vi.mocked(api.post).mockResolvedValue({ data: { data: bundle.plan } });
  await generateMealPlan('2030-01-15');
  expect(api.post).toHaveBeenCalledWith('/meal-plans/generate', { weekStart: '2030-01-15' });
  await expect(generateMealPlan('2030-01-16')).rejects.toThrow('date mismatch');
});
it('rounds the earliest first delivery up to a full date with at least 48 hours lead time', () => {
  expect(firstDeliveryDate(new Date('2030-01-01T12:00:00Z'))).toBe('2030-01-04');
  expect(firstDeliveryDate(new Date('2030-01-01T00:00:00Z'))).toBe('2030-01-03');
});
