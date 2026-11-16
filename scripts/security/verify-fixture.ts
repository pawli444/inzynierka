import type { createSecurityFixture } from './fixture.ts';
export async function verifySecurityFixture(
  fixture: Awaited<ReturnType<typeof createSecurityFixture>>,
) {
  const { gateway, tokens, resources: r } = fixture;
  const cases: [keyof typeof tokens | 'anonymous', string, number][] = [
    ['client', '/health', 200],
    ['client', '/api/v1/users/me', 200],
    ['client', '/api/v1/users/me/profile/config', 200],
    ['client', '/api/v1/users/me/profile', 200],
    ['client', '/api/v1/users/me/addresses', 200],
    ['client', '/api/v1/meals', 200],
    ['client', '/api/v1/meals/categories', 200],
    ['client', '/api/v1/meals/allergens', 200],
    ['client', `/api/v1/meals/${r.mealId}`, 200],
    ['client', '/api/v1/orders', 200],
    ['client', `/api/v1/orders/${r.orderId}`, 200],
    ['client', `/api/v1/orders/${r.orderId}/history`, 200],
    ['client', '/api/v1/payments', 200],
    ['client', `/api/v1/payments/${r.orderId}`, 200],
    ['client', '/api/v1/meal-plans', 200],
    ['client', `/api/v1/meal-plans/${r.planId}`, 200],
    ['client', `/api/v1/meal-plans/${r.planId}/explanation`, 200],
    ['client', '/api/v1/meal-plans/current', 404],
    ['client', '/api/v1/ai/disclosure', 200],
    ['client', '/api/v1/ai/conversations', 200],
    ['client', `/api/v1/ai/conversations/${r.conversationId}`, 200],
    ['client', '/api/v1/delivery/preferences', 200],
    ['admin', '/api/v1/admin/users', 200],
    ['admin', '/api/v1/admin/meals', 200],
    ['admin', '/api/v1/admin/meals/dictionaries', 200],
    ['admin', '/api/v1/admin/notifications', 200],
    ['admin', `/api/v1/admin/deliveries?date=${r.date}`, 200],
    ['admin', `/api/v1/routes/${r.routeId}`, 200],
    ['courier', '/api/v1/routes/today', 200],
    ['courier', `/api/v1/routes/${r.routeId}`, 200],
    ['anonymous', '/api/v1/orders', 401],
    ['client', '/api/v1/admin/users', 403],
    ['admin', `/api/v1/meal-plans/${r.planId}`, 403],
  ];
  const results = [];
  for (const [role, path, expected] of cases) {
    const response = await fetch(gateway + path, {
      headers: role === 'anonymous' ? {} : { Authorization: `Bearer ${tokens[role]}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json();
    if (response.status !== expected)
      throw new Error(
        `Fixture probe failed: ${role} GET ${path} expected ${expected}, received ${response.status}`,
      );
    if (
      path === '/health' &&
      (body.status !== 'ok' ||
        body.services.some((service: { status: string }) => service.status !== 'ok'))
    )
      throw new Error('Not all seven fixture services are healthy');
    if (
      role === 'client' &&
      path === `/api/v1/meal-plans/${r.planId}` &&
      (body.data.id !== r.planId ||
        body.data.days.length !== 7 ||
        body.data.days.some((day: { items: unknown[] }) => day.items.length !== 5))
    )
      throw new Error('Fixture plan snapshot is incomplete');
    if (
      role === 'client' &&
      path === `/api/v1/orders/${r.orderId}` &&
      (body.data.totalPln !== 35000 || body.data.days.length !== 7)
    )
      throw new Error('Fixture order snapshot is incomplete');
    if (
      role === 'client' &&
      path === `/api/v1/payments/${r.orderId}` &&
      (body.data.orderId !== r.orderId || body.data.amountPln !== 35000 || body.data.card !== null)
    )
      throw new Error('Fixture payment summary is invalid');
    if (
      role === 'courier' &&
      path === '/api/v1/routes/today' &&
      (body.data.route.id !== r.routeId || body.data.stops.length !== 1)
    )
      throw new Error('Fixture courier route is incomplete');
    results.push({ role, path, status: response.status });
  }
  return results;
}
