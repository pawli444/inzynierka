import { readFile } from 'node:fs/promises';
import type { createSecurityFixture } from './fixture.ts';
import { localTarget } from '../zap-baseline.ts';
import { assertLocalImportReferences } from '../zap-openapi-smoke.ts';
type Fields = Record<string, unknown>;
const methods = ['get', 'post', 'patch', 'put', 'delete'];
/** Local examples are copied into a temporary spec, never into the source contract. */
export async function activeSpecification(
  fixture: Awaited<ReturnType<typeof createSecurityFixture>>,
) {
  localTarget(fixture.gateway);
  const spec = JSON.parse(
    await readFile(new URL('../../docs/openapi/openapi.json', import.meta.url), 'utf8'),
  );
  assertLocalImportReferences(spec);
  spec.servers = [{ url: fixture.gateway }];
  const r = fixture.resources;
  const profile = {
    sex: 'MALE',
    birthDate: '1995-01-01',
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE',
    goal: 'MAINTENANCE',
  };
  const meal = {
    name: 'Active scan meal',
    description: 'Posiłek kontrolowanego skanu.',
    category: 'BREAKFAST',
    pricePln: 1000,
    weightG: 100,
    calories: 400,
    proteinG: 20,
    carbsG: 50,
    fatG: 10,
    ingredients: [{ code: 'fixture-base', amountG: 100 }],
  };
  const bodies: Record<string, unknown> = {
    'POST /api/v1/auth/register': {
      email: 'zap-register@example.test',
      password: 'FixtureRegister123!ABC',
      firstName: 'Test',
      lastName: 'Test',
    },
    'POST /api/v1/auth/login': {
      email: 'missing-account@example.test',
      password: 'WrongFixturePassword123!',
    },
    'POST /api/v1/auth/refresh': {},
    'POST /api/v1/auth/password-reset/request': { email: 'missing-account@example.test' },
    'POST /api/v1/auth/password-reset/confirm': {
      token: '0'.repeat(64),
      password: 'FixtureReset123!ABC',
    },
    'PATCH /api/v1/users/me/password': {
      oldPassword: 'NotTheRealPassword',
      password: 'FixtureChange123!ABC',
    },
    'POST /api/v1/users/me/profile': profile,
    'PATCH /api/v1/users/me/profile': { weightKg: 80 },
    'PUT /api/v1/users/me/restrictions': { restrictions: [] },
    'POST /api/v1/users/me/addresses': {
      street: 'Testowa 2',
      city: 'Warszawa',
      postalCode: '00-001',
    },
    'PATCH /api/v1/users/me/addresses/{id}': { label: 'Skan' },
    'PATCH /api/v1/admin/users/{id}': { isActive: true },
    'POST /api/v1/admin/meals': meal,
    'PATCH /api/v1/admin/meals/{id}': { name: 'Posiłek kontrolny' },
    'PATCH /api/v1/admin/meals/availability': { ids: [r.mealId], isAvailable: true },
    'PATCH /api/v1/admin/meals/{id}/availability': { isAvailable: true },
    'POST /api/v1/orders': { mealPlanId: r.planId, addressId: r.addressId },
    'PATCH /api/v1/admin/orders/{id}/status': {
      status: 'IN_PREPARATION',
      expectedStatus: 'CONFIRMED',
      reason: 'Kontrola skanera',
    },
    'POST /api/v1/payments/checkout': { orderId: r.orderId },
    'POST /api/v1/meal-plans/generate': { weekStart: r.futureDate },
    'POST /api/v1/ai/conversations': { externalProcessingAccepted: true },
    'POST /api/v1/ai/conversations/{id}/messages': { content: 'Jak planować regularne posiłki?' },
    'PATCH /api/v1/delivery/preferences': { timeWindowFrom: '06:00', timeWindowTo: '10:00' },
    'POST /api/v1/admin/routes/generate': {
      date: r.date,
      courierId: fixture.ids.courier,
      departureTime: '06:00',
    },
  };
  const csv =
    'name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,ingredients\nScan import meal,Posiłek kontrolowanego importu,BREAKFAST,1000,100,400,20,50,10,fixture-base:100\n';
  bodies['POST /api/v1/admin/meals/import'] = { csv };
  bodies['POST /api/v1/admin/meals/import/preview'] = { csv };
  delete spec.paths['/api/v1/auth/logout'];
  for (const [path, item] of Object.entries(spec.paths) as [string, Fields][]) {
    if ('servers' in item) throw new Error('Unexpected path server');
    for (const method of methods) {
      const operation = item[method] as Fields | undefined;
      if (!operation) continue;
      if ('servers' in operation) throw new Error('Unexpected operation server');
      for (const param of (operation.parameters ?? []) as Fields[]) {
        const schema = param.schema as Fields;
        if (param.in === 'path') {
          const id = path.startsWith('/api/v1/admin/users/')
            ? fixture.ids.client
            : path.includes('/addresses/')
              ? r.addressId
              : path.includes('/meals/')
                ? r.mealId
                : path.includes('/orders/') || path.includes('/payments/')
                  ? r.orderId
                  : path.includes('/meal-plans/')
                    ? r.planId
                    : path.includes('/conversations/')
                      ? r.conversationId
                      : path.includes('/notifications/')
                        ? r.notificationId
                        : param.name === 'stopId'
                          ? r.stopId
                          : r.routeId;
          schema.example = id;
        } else if (param.name === 'q') schema.example = 'BREAKFAST';
        else if (param.name === 'date') schema.example = r.date;
        else if (param.name === 'Idempotency-Key') schema.example = 'active-scan-fixture';
      }
      const body = operation.requestBody as { content?: Record<string, Fields> } | undefined;
      const example = bodies[`${method.toUpperCase()} ${path}`];
      if (body?.content && example !== undefined) {
        if (body.content['application/json']) body.content['application/json'].example = example;
        if (path.endsWith('/import'))
          for (const type of ['text/csv', 'application/csv'])
            if (body.content[type]) body.content[type].example = csv;
      }
    }
  }
  return spec;
}
