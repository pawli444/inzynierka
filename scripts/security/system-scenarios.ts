import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export interface SystemHarness {
  api(
    path: string,
    options?: {
      method?: string;
      token?: string;
      body?: unknown;
      raw?: string;
      headers?: Record<string, string>;
      status?: number;
      timeoutMs?: number;
    },
  ): Promise<{ data: ReturnType<typeof JSON.parse>; headers: IncomingHttpHeaders; status: number }>;
  sql(database: string, query: string): string;
  completeSession(id: string): ReturnType<typeof JSON.parse>;
  webhookSecret: string;
}
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
export async function runSystemScenarios({
  api,
  sql,
  completeSession,
  webhookSecret,
}: SystemHarness) {
  const evidence: { scenario: string; result: unknown }[] = [];
  const wait = async (database: string, query: string, expected: string) => {
    const end = Date.now() + 40000;
    do {
      if (sql(database, query) === expected) return;
      await new Promise((r) => setTimeout(r, 500));
    } while (Date.now() < end);
    throw new Error(`Worker condition did not settle in ${database}`);
  };
  const health = (await api('/health')).data;
  if (health.status !== 'ok' || health.services.length !== 7)
    throw new Error('Seven services are not healthy');
  await api('/api/v1/users/me', { status: 401 });
  const actors = [];
  for (const role of ['CLIENT', 'ADMIN', 'COURIER']) {
    const credentials = {
      email: `${role.toLowerCase()}-${randomUUID()}@example.test`,
      password: `ReadOnly-${randomBytes(12).toString('hex')}Aa1!`,
      firstName: 'Test',
      lastName: role,
    };
    const registered = (
      await api('/api/v1/auth/register', { method: 'POST', body: credentials, status: 201 })
    ).data.data.user;
    if (!/^[a-f0-9-]{36}$/i.test(registered.id)) throw new Error('Invalid fixture user ID');
    if (role !== 'CLIENT')
      sql('users', `UPDATE "User" SET role=${literal(role)} WHERE id=${literal(registered.id)}`);
    const login = await api('/api/v1/auth/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    });
    if (login.data.data.user.role !== role) throw new Error('Fixture role bootstrap failed');
    if (
      !login.headers['set-cookie']?.some(
        (cookie) =>
          cookie.includes('refresh_token=') &&
          cookie.includes('Secure') &&
          cookie.includes('HttpOnly'),
      )
    )
      throw new Error('Production secure session cookie missing');
    actors.push({
      id: registered.id,
      token: login.data.data.accessToken,
      cookies: login.headers['set-cookie']!,
    });
  }
  const [client, admin, courier] = actors;
  await api('/api/v1/admin/users', { token: client.token, status: 403 });
  await api('/api/v1/admin/users', { token: admin.token });
  evidence.push({
    scenario: 'registration-login-and-rbac',
    result: {
      roles: ['CLIENT', 'ADMIN', 'COURIER'],
      secureRefreshCookie: true,
      anonymous: 401,
      clientAdmin: 403,
    },
  });
  const profile = (
    await api('/api/v1/users/me/profile', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: {
        sex: 'MALE',
        birthDate: '1995-06-15',
        heightCm: 180,
        weightKg: 80,
        activityLevel: 'MODERATE',
        goal: 'MAINTENANCE',
        weeklyBudgetPln: 70000,
      },
    })
  ).data.data;
  const address = (
    await api('/api/v1/users/me/addresses', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
    })
  ).data.data;
  await api('/api/v1/delivery/preferences', {
    method: 'PATCH',
    token: client.token,
    body: { timeWindowFrom: '06:00', timeWindowTo: '10:00' },
  });
  const nutrients = {
    calories: Math.round(profile.targetCalories / 5),
    proteinG: Number((profile.targetProteinG / 5).toFixed(2)),
    carbsG: Number((profile.targetCarbsG / 5).toFixed(2)),
    fatG: Number((profile.targetFatG / 5).toFixed(2)),
  };
  if (Object.values(nutrients).some((v) => !Number.isFinite(v)))
    throw new Error('Invalid nutrition targets');
  sql(
    'menu',
    `INSERT INTO "Ingredient" (code,name,"caloriesPer100g","proteinPer100g","carbsPer100g","fatPer100g",source) VALUES ('system-base','System smoke ingredient',${nutrients.calories},${nutrients.proteinG},${nutrients.carbsG},${nutrients.fatG},'isolated-system-test')`,
  );
  const categories = ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'];
  const mealIds: string[] = [];
  for (const category of categories)
    for (let variant = 0; variant < 4; variant++) {
      const meal = (
        await api('/api/v1/admin/meals', {
          method: 'POST',
          token: admin.token,
          status: 201,
          body: {
            name: `${category} smoke ${variant}`,
            description: 'Posiłek izolowanego testu uruchomienia.',
            category,
            ...nutrients,
            pricePln: 1000,
            weightG: 100,
            ingredients: [{ code: 'system-base', amountG: 100 }],
          },
        })
      ).data.data;
      if (variant === 0) mealIds.push(meal.id);
    }
  const date = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const generated = (
    await api('/api/v1/meal-plans/generate', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { weekStart: date },
    })
  ).data.data;
  if (
    !generated.feasible ||
    generated.days.length !== 7 ||
    generated.days.some((day: { items: unknown[] }) => day.items.length !== 5)
  )
    throw new Error('Optimizer did not return a feasible 7x5 plan');
  await api(`/api/v1/meal-plans/${generated.id}/accept`, {
    method: 'PATCH',
    token: client.token,
    body: {},
  });
  const order = (
    await api('/api/v1/orders', {
      method: 'POST',
      token: client.token,
      status: 201,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { mealPlanId: generated.id, addressId: address.id },
    })
  ).data.data;
  if (order.totalPln !== 35000) throw new Error('Unexpected server-side price');
  const payment = (
    await api('/api/v1/payments/checkout', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { orderId: order.id },
    })
  ).data.data;
  const session = completeSession(payment.sessionId);
  const event = {
    id: 'evt_system_' + randomUUID(),
    object: 'event',
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    type: 'checkout.session.completed',
    data: { object: session },
  };
  const raw = JSON.stringify(event),
    timestamp = Math.floor(Date.now() / 1000);
  const signature = `t=${timestamp},v1=${createHmac('sha256', webhookSecret).update(`${timestamp}.${raw}`).digest('hex')}`;
  await api('/api/v1/payments/webhook', {
    method: 'POST',
    raw,
    headers: { 'Stripe-Signature': signature },
  });
  await api('/api/v1/payments/webhook', {
    method: 'POST',
    raw,
    headers: { 'Stripe-Signature': signature },
  });
  await wait('orders', `SELECT status FROM "Order" WHERE id=${literal(order.id)}`, 'CONFIRMED');
  await wait(
    'delivery',
    `SELECT count(*) FROM "Delivery" WHERE "orderId"=${literal(order.id)}`,
    '7',
  );
  const paid = (await api(`/api/v1/payments/${order.id}`, { token: client.token })).data.data;
  if (paid.status !== 'SUCCEEDED') throw new Error('Payment did not settle');

  assert.equal(order.addressSnapshot.id, address.id);
  assert.equal(order.addressSnapshot.street, address.street);
  const changedStreet = 'Zmieniona 2';
  const editedAddress = (
    await api(`/api/v1/users/me/addresses/${address.id}`, {
      method: 'PATCH',
      token: client.token,
      body: { street: changedStreet },
    })
  ).data.data;
  assert.equal(editedAddress.id, address.id);
  assert.equal(editedAddress.street, changedStreet);
  const storedOrder = (await api(`/api/v1/orders/${order.id}`, { token: client.token })).data.data;
  assert.deepEqual(storedOrder.addressSnapshot, order.addressSnapshot);

  await api(`/api/v1/meal-plans/${generated.id}`, { token: admin.token, status: 403 });
  evidence.push({
    scenario: 'profile-menu-optimization-order-payment-saga',
    result: {
      mealsCreated: 20,
      planDays: 7,
      mealsPerDay: 5,
      totalPln: 35000,
      payment: paid.status,
      order: 'CONFIRMED',
      deliveryProjectionCount: 7,
      addressSnapshotPreserved: true,
      duplicateWebhookAccepted: true,
      externalStripe: 'isolated HTTPS fixture used by the real Stripe SDK',
    },
  });

  // A coherent seven-day historical fixture exercises today's courier completion.
  // Current public checkout correctly refuses backdated orders.
  const today = new Date().toISOString().slice(0, 10),
    historicId = randomUUID();
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(Date.parse(today) + (i - 6) * 86400000).toISOString().slice(0, 10),
  );
  const deliveryIds = days.map(() => randomUUID());
  sql(
    'orders',
    `INSERT INTO "Order" (id,"orderNumber","userId","mealPlanId","idempotencyKey","requestHash",status,"subtotalPln","totalPln","startDate","endDate","addressSnapshot","offerSnapshot","checkoutStartedAt","createdAt","updatedAt") VALUES (${literal(historicId)},${literal('HISTORY-' + randomUUID())},${literal(client.id)},${literal(randomUUID())},${literal(randomUUID())},'system-historical','OUT_FOR_DELIVERY',35000,35000,${literal(days[0])},${literal(today)},'{"street":"Testowa 1","city":"Warszawa","postalCode":"00-001"}','{"fixture":"historical-courier"}',NOW()-INTERVAL '9 days',NOW()-INTERVAL '9 days',NOW());` +
      days
        .flatMap((day) =>
          categories.map(
            (slot, j) =>
              `INSERT INTO "OrderItem" (id,"orderId","deliveryDate",slot,"mealId","mealName","unitPricePln") VALUES (${literal(randomUUID())},${literal(historicId)},${literal(day)},${literal(slot)},${literal(mealIds[j])},'Historical fixture meal',1000);`,
          ),
        )
        .join('') +
      days
        .slice(0, 6)
        .map(
          (day, i) =>
            `INSERT INTO "CompletedDelivery" ("deliveryId","orderId","deliveryDate","deliveredAt") VALUES (${literal(deliveryIds[i])},${literal(historicId)},${literal(day)},${literal(day + 'T08:00:00Z')});`,
        )
        .join(''),
  );
  sql(
    'delivery',
    `INSERT INTO "DeliveryOrder" ("orderId","userId",status) VALUES (${literal(historicId)},${literal(client.id)},'CONFIRMED');` +
      days
        .map(
          (day, i) =>
            `INSERT INTO "Delivery" (id,"orderId","userId","deliveryDate",address,latitude,longitude,"geocodingStatus",status,"timeWindowFrom","timeWindowTo") VALUES (${literal(deliveryIds[i])},${literal(historicId)},${literal(client.id)},${literal(day)},'{"street":"Testowa 1","city":"Warszawa","postalCode":"00-001"}',52,21,'VERIFIED',${literal(i < 6 ? 'DELIVERED' : 'SCHEDULED')},'06:00','10:00');`,
        )
        .join(''),
  );
  const route = (
    await api('/api/v1/admin/routes/generate', {
      method: 'POST',
      token: admin.token,
      status: 201,
      body: { date: today, courierId: courier.id },
    })
  ).data.data;
  await api(`/api/v1/routes/${route.route.id}`, { token: courier.token });
  await api(`/api/v1/routes/${route.route.id}/start`, {
    method: 'POST',
    token: courier.token,
    body: {},
  });
  await api(`/api/v1/routes/${route.route.id}/stops/${route.stops[0].id}/complete`, {
    method: 'PATCH',
    token: courier.token,
    body: {},
  });
  await wait('orders', `SELECT status FROM "Order" WHERE id=${literal(historicId)}`, 'DELIVERED');
  const finished = (await api(`/api/v1/routes/${route.route.id}`, { token: courier.token })).data
    .data;
  if (finished.route.status !== 'COMPLETED') throw new Error('Courier route not completed');
  evidence.push({
    scenario: 'courier-and-delivery-saga',
    result: {
      fixture:
        'Historical order with six earlier receipts, seeded only for the today-only delivery rule',
      route: 'COMPLETED',
      order: 'DELIVERED',
      realWorkerProjection: true,
      ors: 'existing local mock mode',
    },
  });
  await wait(
    'notifications',
    "SELECT CASE WHEN count(*) FILTER (WHERE status='SKIPPED')>=3 THEN 'ready' ELSE 'waiting' END FROM \"Notification\"",
    'ready',
  );
  await api('/api/v1/admin/notifications', { token: admin.token });
  evidence.push({
    scenario: 'notifications',
    result: {
      transport: 'noop',
      status: 'SKIPPED',
      welcomeEventsConsumed: true,
      sendGridRequired: false,
    },
  });
  const jar = client.cookies.map((cookie) => cookie.split(';')[0]);
  const csrf = decodeURIComponent(
    jar.find((cookie) => cookie.startsWith('csrf_token='))!.slice('csrf_token='.length),
  );
  await api('/api/v1/auth/refresh', {
    method: 'POST',
    body: {},
    headers: { Cookie: jar.join('; '), 'X-CSRF-Token': csrf },
  });
  evidence.push({
    scenario: 'production-session-refresh',
    result: { status: 200, secureCookieThroughHttps: true },
  });
  return evidence;
}
