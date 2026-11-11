import { randomUUID } from 'node:crypto';
import { checkoutBody, checkoutHash } from '../src/checkout.ts';

it('hashes canonical client input identically across UUID letter casing', () => {
  const id = randomUUID();
  const original = checkoutBody.parse({ mealPlanId: id });
  const uppercase = checkoutBody.parse({ mealPlanId: id.toUpperCase() });
  expect(checkoutHash(uppercase)).toBe(checkoutHash(original));
  expect(checkoutHash(checkoutBody.parse({ mealPlanId: randomUUID() }))).not.toBe(
    checkoutHash(original),
  );
});
