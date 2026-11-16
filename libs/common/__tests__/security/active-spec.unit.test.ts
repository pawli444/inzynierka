import { readFile } from 'node:fs/promises';
import { activeSpecification } from '../../../../scripts/security/active-spec.ts';
import { createMealSchema } from '../../../../services/menu-service/src/menu/validation.ts';
import { checkoutBody } from '../../../../services/orders-service/src/checkout.ts';
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const fixture = {
  gateway: 'http://127.0.0.1:12345',
  ids: { client: id(1), admin: id(2), courier: id(3) },
  resources: {
    addressId: id(4),
    mealId: id(5),
    planId: id(6),
    orderId: id(7),
    conversationId: id(8),
    notificationId: id(9),
    routeId: id(10),
    stopId: id(11),
    date: '2026-12-01',
    futureDate: '2026-12-15',
  },
} as never;
it('binds owned resource IDs, preserves contracts, and never targets actor deactivation', async () => {
  const before = await readFile(
    new URL('../../../../docs/openapi/openapi.json', import.meta.url),
    'utf8',
  );
  const spec = await activeSpecification(fixture);
  expect(spec.servers).toEqual([{ url: 'http://127.0.0.1:12345' }]);
  expect(spec.paths['/api/v1/auth/logout']).toBeUndefined();
  expect(spec.paths['/api/v1/admin/users/{id}'].patch.parameters[0].schema.example).toBe(id(1));
  expect(
    spec.paths['/api/v1/routes/{id}/stops/{stopId}/complete'].patch.parameters.map(
      (p: { schema: { example: string } }) => p.schema.example,
    ),
  ).toEqual([id(10), id(11)]);
  expect(
    await readFile(new URL('../../../../docs/openapi/openapi.json', import.meta.url), 'utf8'),
  ).toBe(before);
});
it('uses write examples accepted by the production meal and order DTO validators', async () => {
  const spec = await activeSpecification(fixture);
  expect(
    createMealSchema.safeParse(
      spec.paths['/api/v1/admin/meals'].post.requestBody.content['application/json'].example,
    ).success,
  ).toBe(true);
  expect(
    checkoutBody.safeParse(
      spec.paths['/api/v1/orders'].post.requestBody.content['application/json'].example,
    ).success,
  ).toBe(true);
});
it('refuses a scan target outside loopback', async () => {
  await expect(activeSpecification({ gateway: 'http://external.test' } as never)).rejects.toThrow();
});
