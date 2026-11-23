import { performance } from 'node:perf_hooks';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { SystemHarness } from '../security/system-scenarios.ts';

export type FaultTarget =
  'menu-service' | 'recommendations-service' | 'redis' | 'postgres' | 'fixture-groq';
export interface ResilienceControl {
  change(action: 'stop' | 'start' | 'restart', service: FaultTarget): void;
  ready(): boolean;
  appProcesses(): Record<string, { id: string; startedAt: string; restarts: number }>;
  cacheErrors(): number;
  record(row: Record<string, unknown>): void;
}
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

/** No quota overrides: all fault cases run against production settings and real worker loops. */
export async function runResilienceScenarios(h: SystemHarness, control: ResilienceControl) {
  const wait = async (condition: () => boolean, label: string, timeoutMs = 60000) => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (condition()) return;
      await sleep(400);
    }
    throw new Error('Recovery timed out: ' + label);
  };
  const scenario = async (name: string, work: () => Promise<Record<string, unknown>>) => {
    const row: Record<string, unknown> = {
      scenario: name,
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    };
    control.record(row);
    const start = performance.now();
    const wallStart = Date.now();
    try {
      Object.assign(row, await work(), {
        status: 'PASS',
        durationMs: performance.now() - start,
        wallDurationMs: Date.now() - wallStart,
      });
      console.log(JSON.stringify({ scenario: name, status: 'PASS', durationMs: row.durationMs }));
    } catch (error) {
      Object.assign(row, {
        status: 'FAIL',
        durationMs: performance.now() - start,
        wallDurationMs: Date.now() - wallStart,
      });
      throw error;
    }
  };
  const outage = async (
    target: Exclude<FaultTarget, 'postgres'>,
    work: () => Promise<Record<string, unknown>>,
  ) => {
    control.change('stop', target);
    let result: Record<string, unknown>;
    try {
      result = await work();
    } finally {
      control.change('start', target);
    }
    await wait(control.ready, target);
    return result;
  };
  const actors = [];
  for (const role of ['CLIENT', 'ADMIN']) {
    const credentials = {
      email: `chaos-${randomUUID()}@example.test`,
      password: 'Chaos-' + randomBytes(16).toString('hex') + 'Aa1!',
      firstName: 'Chaos',
      lastName: role,
    };
    const user = (
      await h.api('/api/v1/auth/register', { method: 'POST', body: credentials, status: 201 })
    ).data.data.user;
    if (role === 'ADMIN')
      h.sql('users', `UPDATE "User" SET role='ADMIN' WHERE id=${literal(user.id)}`);
    const login = (
      await h.api('/api/v1/auth/login', {
        method: 'POST',
        body: { email: credentials.email, password: credentials.password },
      })
    ).data.data;
    actors.push({ id: user.id as string, token: login.accessToken as string, credentials });
  }
  const [client, admin] = actors;
  const profile = (
    await h.api('/api/v1/users/me/profile', {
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
    await h.api('/api/v1/users/me/addresses', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
    })
  ).data.data;
  const nutrients = {
    calories: Math.round(profile.targetCalories / 5),
    proteinG: Number((profile.targetProteinG / 5).toFixed(2)),
    carbsG: Number((profile.targetCarbsG / 5).toFixed(2)),
    fatG: Number((profile.targetFatG / 5).toFixed(2)),
  };
  h.sql(
    'menu',
    `INSERT INTO "Ingredient" (code,name,"caloriesPer100g","proteinPer100g","carbsPer100g","fatPer100g",source) VALUES ('chaos-base','Chaos fixture',${nutrients.calories},${nutrients.proteinG},${nutrients.carbsG},${nutrients.fatG},'isolated-chaos-test')`,
  );
  for (const category of ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'])
    for (let variant = 0; variant < 4; variant++)
      await h.api('/api/v1/admin/meals', {
        method: 'POST',
        token: admin.token,
        status: 201,
        body: {
          name: `${category} chaos ${variant}`,
          description: 'Izolowany test odporności.',
          category,
          ...nutrients,
          pricePln: 1000,
          weightG: 100,
          ingredients: [{ code: 'chaos-base', amountG: 100 }],
        },
      });
  const week = (offset: number) =>
    new Date(Date.now() + (14 + offset * 7) * 86400000).toISOString().slice(0, 10);
  const generate = async (offset: number) => {
    const plan = (
      await h.api('/api/v1/meal-plans/generate', {
        method: 'POST',
        token: client.token,
        status: 201,
        body: { weekStart: week(offset) },
      })
    ).data.data;
    check(
      plan.feasible &&
        plan.days.length === 7 &&
        plan.days.every((day: { items: unknown[] }) => day.items.length === 5),
      'Invalid generated plan',
    );
    return plan;
  };
  const initialPlan = await generate(0);
  await h.api(`/api/v1/meal-plans/${initialPlan.id}/accept`, {
    method: 'PATCH',
    token: client.token,
    body: {},
  });
  const order = (
    await h.api('/api/v1/orders', {
      method: 'POST',
      token: client.token,
      status: 201,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { mealPlanId: initialPlan.id, addressId: address.id },
    })
  ).data.data;
  const payment = (
    await h.api('/api/v1/payments/checkout', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { orderId: order.id },
    })
  ).data.data;
  const conversation = (
    await h.api('/api/v1/ai/conversations', {
      method: 'POST',
      token: client.token,
      status: 201,
      body: { externalProcessingAccepted: true },
    })
  ).data.data;
  const chat = (status = 201) =>
    h.api(`/api/v1/ai/conversations/${conversation.id}/messages`, {
      method: 'POST',
      token: client.token,
      status,
      body: { content: 'Jak urozmaicić posiłki warzywami?' },
    });
  await chat();
  control.record({
    scenario: 'production-fixture',
    status: 'PASS',
    users: 2,
    meals: 20,
    planDays: 7,
    planItems: 35,
    order: 'PENDING_PAYMENT',
    groq: 'real HTTPS client with local provider',
    productionRateLimits: true,
  });

  await scenario('menu-service-outage', async () => {
    const before = h.sql('recommendations', 'SELECT count(*) FROM "MealPlan"');
    const result = await outage('menu-service', async () => {
      await h.api('/api/v1/meal-plans/generate', {
        method: 'POST',
        token: client.token,
        status: 503,
        body: { weekStart: week(1) },
      });
      await h.api('/api/v1/users/me', { token: client.token });
      await h.api('/api/v1/orders', { token: client.token });
      const health = (await h.api('/health')).data;
      check(health.status === 'degraded', 'Health did not report degradation');
      check(
        h.sql('recommendations', 'SELECT count(*) FROM "MealPlan"') === before,
        'Failed generation persisted a plan',
      );
      return {
        generation: 503,
        users: 200,
        orders: 200,
        gatewayHealth: 'degraded',
        unexpectedPlans: 0,
      };
    });
    await generate(1);
    return { ...result, recoveredGeneration: 201 };
  });

  let paymentEventId = '';
  let webhook = '';
  const sendWebhook = () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = `t=${timestamp},v1=${createHmac('sha256', h.webhookSecret).update(`${timestamp}.${webhook}`).digest('hex')}`;
    return h.api('/api/v1/payments/webhook', {
      method: 'POST',
      raw: webhook,
      headers: { 'Stripe-Signature': signature },
    });
  };
  await scenario('redis-outage-and-outbox-recovery', async () => {
    const cacheErrors = control.cacheErrors();
    let pendingId = '';
    const result = await outage('redis', async () => {
      const start = performance.now();
      const denied = await Promise.all(
        [
          {
            operation: 'login',
            run: () =>
              h.api('/api/v1/auth/login', {
                method: 'POST',
                status: 503,
                timeoutMs: 3000,
                body: { email: client.credentials.email, password: client.credentials.password },
              }),
          },
          {
            operation: 'checkout',
            run: () =>
              h.api('/api/v1/payments/checkout', {
                method: 'POST',
                token: client.token,
                status: 503,
                timeoutMs: 3000,
                body: { orderId: order.id },
              }),
          },
        ].map(async ({ operation, run }) => {
          const began = performance.now();
          const response = await run();
          check(
            response.data?.error?.code === 'SERVICE_UNAVAILABLE' &&
              response.data?.error?.message === 'Internal server error',
            operation + ' did not return a protected application 503',
          );
          return { operation, status: response.status, durationMs: performance.now() - began };
        }),
      );
      const plan = await generate(2);
      check(control.cacheErrors() > cacheErrors, 'Cache bypass was not observed');
      check(
        h.sql(
          'recommendations',
          `SELECT status FROM "OutboxEvent" WHERE "aggregateId"=${literal(plan.id)}`,
        ) === 'PENDING',
        'Plan event was lost during Redis outage',
      );
      const ai = await chat();
      check(
        ai.headers['ratelimit-policy'] === 'local-emergency',
        'AI emergency limiter not reported',
      );
      const completed = h.completeSession(payment.sessionId);
      paymentEventId = 'evt_chaos_' + randomUUID();
      webhook = JSON.stringify({
        id: paymentEventId,
        object: 'event',
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: { object: completed },
      });
      await sendWebhook();
      check(
        h.sql('payments', `SELECT status FROM "Payment" WHERE id=${literal(payment.paymentId)}`) ===
          'SUCCEEDED',
        'Webhook did not persist payment',
      );
      pendingId = h.sql(
        'payments',
        `SELECT id FROM "OutboxEvent" WHERE type='payment.succeeded' AND "aggregateId"=${literal(payment.paymentId)} AND status='PENDING'`,
      );
      check(/^[a-f0-9-]{36}$/i.test(pendingId), 'Payment outbox event missing');
      check(
        h.sql('orders', `SELECT status FROM "Order" WHERE id=${literal(order.id)}`) ===
          'PENDING_PAYMENT',
        'Order unexpectedly consumed an event without Redis',
      );
      check(
        performance.now() - start < 20000,
        'Redis outage exceeded the intentional short-outage budget',
      );
      return {
        login: 503,
        checkout: 503,
        generatedWithoutCache: true,
        ai: 201,
        aiLimiter: 'local-emergency',
        webhook: 200,
        paymentSaved: 'SUCCEEDED',
        outbox: 'PENDING',
        measuredOutageWorkMs: performance.now() - start,
        deniedOperations: denied,
      };
    });
    await wait(
      () =>
        h.sql('orders', `SELECT status FROM "Order" WHERE id=${literal(order.id)}`) === 'CONFIRMED',
      'payment saga',
    );
    await wait(
      () =>
        h.sql(
          'delivery',
          `SELECT count(*) FROM "Delivery" WHERE "orderId"=${literal(order.id)}`,
        ) === '7',
      'delivery projection',
    );
    await wait(
      () =>
        h.sql('payments', `SELECT status FROM "OutboxEvent" WHERE id=${literal(pendingId)}`) ===
        'PUBLISHED',
      'outbox publication',
    );
    await sendWebhook();
    check(
      h.sql(
        'payments',
        `SELECT count(*) FROM "ProcessedWebhook" WHERE "stripeEventId"=${literal(paymentEventId)}`,
      ) === '1',
      'Duplicate webhook inbox',
    );
    check(
      h.sql(
        'orders',
        `SELECT count(*) FROM "OrderStatusHistory" WHERE "orderId"=${literal(order.id)} AND "to"='CONFIRMED'`,
      ) === '1',
      'Duplicate business effect',
    );
    check(
      h.sql(
        'payments',
        `SELECT count(*) FROM "OutboxEvent" WHERE type='payment.succeeded' AND "aggregateId"=${literal(payment.paymentId)}`,
      ) === '1',
      'Duplicate payment event',
    );
    await h.api('/api/v1/auth/login', {
      method: 'POST',
      body: { email: client.credentials.email, password: client.credentials.password },
    });
    return {
      ...result,
      recoveredOrder: 'CONFIRMED',
      deliveries: 7,
      recoveredOutbox: 'PUBLISHED',
      duplicateWebhookEffects: 0,
      recoveredLogin: 200,
    };
  });

  await scenario('recommendations-service-outage', async () => {
    const result = await outage('recommendations-service', async () => {
      await h.api('/api/v1/meals');
      await h.api('/api/v1/orders', { token: client.token });
      await h.api(`/api/v1/orders/${order.id}`, { token: client.token });
      await h.api('/api/v1/meal-plans/generate', {
        method: 'POST',
        token: client.token,
        status: 503,
        body: { weekStart: week(3) },
      });
      return { menu: 200, orderList: 200, savedOrder: 200, generation: 503 };
    });
    await generate(3);
    return { ...result, recoveredGeneration: 201 };
  });

  await scenario('groq-provider-outage', async () => {
    const before = h.sql(
      'recommendations',
      `SELECT count(*) FROM "AiMessage" WHERE "conversationId"=${literal(conversation.id)}`,
    );
    const result = await outage('fixture-groq', async () => {
      await chat(503);
      await h.api('/api/v1/meals');
      await h.api('/api/v1/orders', { token: client.token });
      await generate(4);
      check(
        h.sql(
          'recommendations',
          `SELECT count(*) FROM "AiMessage" WHERE "conversationId"=${literal(conversation.id)}`,
        ) === before,
        'Failed chat saved partial messages',
      );
      return { chat: 503, menu: 200, orders: 200, generation: 201, partialMessages: 0 };
    });
    await chat();
    check(
      Number(
        h.sql(
          'recommendations',
          `SELECT count(*) FROM "AiMessage" WHERE "conversationId"=${literal(conversation.id)}`,
        ),
      ) ===
        Number(before) + 2,
      'Chat recovery did not save one message pair',
    );
    return { ...result, recoveredChat: 201 };
  });

  await scenario('postgres-restart-and-data-integrity', async () => {
    const producers = ['users', 'menu', 'recommendations', 'orders', 'payments', 'delivery'];
    await wait(
      () =>
        producers.every(
          (db) => h.sql(db, `SELECT count(*) FROM "OutboxEvent" WHERE status<>'PUBLISHED'`) === '0',
        ),
      'pending outboxes',
    );
    await wait(
      () =>
        Number(
          h.sql('notifications', `SELECT count(*) FROM "Notification" WHERE status='SKIPPED'`),
        ) >= 3,
      'notification jobs',
    );
    const notificationEvents: string[] = [];
    for (const db of producers) {
      const ids = h.sql(
        db,
        `SELECT id FROM "OutboxEvent" WHERE type IN ('user.registered','mealplan.generated','order.created','payment.succeeded','delivery.scheduled') ORDER BY id`,
      );
      if (ids) notificationEvents.push(...ids.split('\n'));
    }
    await wait(
      () =>
        Number(
          h.sql(
            'notifications',
            `SELECT count(*) FROM "ProcessedEvent" WHERE "eventId" IN (${notificationEvents.map(literal).join(',')})`,
          ),
        ) === notificationEvents.length,
      'notification event consumption',
    );
    await wait(
      () =>
        h.sql(
          'notifications',
          `SELECT count(*) FROM "Notification" WHERE status IN ('QUEUED','SENDING','FAILED') AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= CURRENT_TIMESTAMP)`,
        ) === '0',
      'immediate notification dispatch',
    );
    const tables: Record<string, string[]> = {
      users: ['User', 'NutritionProfile', 'UserRestriction', 'Address'],
      menu: ['Meal', 'MealIngredient', 'Ingredient'],
      recommendations: ['MealPlan', 'MealPlanDay', 'MealPlanItem', 'AiConversation', 'AiMessage'],
      orders: ['Order', 'OrderItem', 'OrderStatusHistory'],
      payments: ['Payment', 'ProcessedWebhook'],
      notifications: ['Notification'],
      delivery: ['DeliveryPreference', 'DeliveryOrder', 'Delivery'],
    };
    const snapshot = () =>
      Object.fromEntries(
        Object.entries(tables).map(([db, names]) => [
          db,
          Object.fromEntries(
            names.map((table) => {
              const ignore = [
                'updatedAt',
                'passwordHash',
                ...(table === 'Delivery' ? ['latitude', 'longitude', 'geocodingStatus'] : []),
              ];
              const projection = `(to_jsonb(t) - ARRAY[${ignore.map(literal).join(',')}])`;
              return [
                table,
                h.sql(
                  db,
                  `SELECT count(*) || ':' || md5(COALESCE(jsonb_agg(${projection} ORDER BY ${projection}::text), '[]'::jsonb)::text) FROM "${table}" AS t`,
                ),
              ];
            }),
          ),
        ]),
      );
    const before = snapshot();
    const processes = control.appProcesses();
    control.change('restart', 'postgres');
    await wait(control.ready, 'all service database pools');
    const recovered = snapshot();
    check(
      JSON.stringify(recovered) === JSON.stringify(before),
      'Business data changed across database restart',
    );
    const afterProcesses = control.appProcesses();
    check(
      JSON.stringify(afterProcesses) === JSON.stringify(processes),
      'Application processes restarted after PostgreSQL connection loss',
    );
    await h.api('/api/v1/users/me/profile', { token: client.token });
    await h.api(`/api/v1/orders/${order.id}`, { token: client.token });
    await generate(5);
    await chat();
    check((await h.api('/health')).data.status === 'ok', 'Gateway did not recover');
    return {
      fingerprintBefore: before,
      fingerprintAfter: recovered,
      databasesVerified: 7,
      notificationEventsConsumed: notificationEvents.length,
      applicationRestarts: 0,
      recoveredGeneration: 201,
      recoveredChat: 201,
      gatewayHealth: 'ok',
    };
  });
}
