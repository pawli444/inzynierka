import { verify } from 'jsonwebtoken';
import {
  userFactory,
  profileFactory,
  mealFactory,
  planFactory,
  orderFactory,
  authToken,
  testJwtSecret,
  testDatabase,
} from '../src/index.ts';
import { evaluatePlan } from '../../../services/recommendations-service/src/evaluation/evaluate-plan.ts';

it('creates independent fixtures and a nutritionally coherent, feasible seven-day plan', () => {
  const first = userFactory(),
    second = userFactory({ role: 'COURIER' });
  expect(first.id).not.toBe(second.id);
  const a = planFactory(),
    b = planFactory();
  expect(evaluatePlan(a, profileFactory()).feasible).toBe(true);
  a.days[0].items[0].meal.allergenCodes.push('MILK');
  expect(b.days[0].items[0].meal.allergenCodes).toEqual([]);
  expect(a.days[4].items[0].meal.allergenCodes).toEqual([]);
  expect(mealFactory({ category: 'DINNER', pricePln: 1234 })).toMatchObject({
    category: 'DINNER',
    pricePln: 1234,
  });
  expect(orderFactory({ userId: first.id, mealPlanId: 'plan-fixture' })).toMatchObject({
    userId: first.id,
    mealPlanId: 'plan-fixture',
    totalPln: 35000,
  });
});
it.each(['CLIENT', 'ADMIN', 'COURIER'] as const)(
  'signs a test token for %s with the actual application claims',
  (role) => {
    const user = userFactory({ role });
    expect(verify(authToken(role, user.id), testJwtSecret)).toMatchObject({ role, sub: user.id });
  },
);
it.each([
  'postgresql://x@remote.example/nutriplan_test',
  'postgresql://x@localhost/users',
  'postgresql://x@localhost/nutriplan_test?options=unsafe',
  'invalid',
])('refuses reset destinations outside the isolated test scope', (raw) => {
  expect(() => testDatabase(raw)).toThrow();
});
