import { createServer, type Server } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { Router, type Express } from 'express';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  issueAccessToken,
  ServiceUnavailableError,
  createRedisRateLimiter,
} from '@nutriplan/common';
import { PrismaClient as UsersDatabase } from '../../services/users-service/src/generated/prisma/client.ts';
import { createAuthRouter } from '../../services/users-service/src/auth/routes.ts';
import { createPasswordRouter } from '../../services/users-service/src/auth/passwords.ts';
import { createLoginProtection } from '../../services/users-service/src/auth/protection.ts';
import { createProfileRouter } from '../../services/users-service/src/nutrition/routes.ts';
import { createUsersApp } from '../../services/users-service/src/app.ts';
import { createMenuDatabase } from '../../services/menu-service/src/database.ts';
import { createMenuApp } from '../../services/menu-service/src/app.ts';
import { createMenuRouter } from '../../services/menu-service/src/menu/routes.ts';
import { createMeal } from '../../services/menu-service/src/menu/catalog.ts';
import { getMenuVersion } from '../../services/menu-service/src/menu/snapshot.ts';
import { createRecommendationsDatabase } from '../../services/recommendations-service/src/database.ts';
import { createRecommendationsApp } from '../../services/recommendations-service/src/app.ts';
import { saveGeneratedPlan } from '../../services/recommendations-service/src/plans/repository.ts';
import { DEFAULT_OPTIMIZER_RULES } from '../../services/recommendations-service/src/evaluation/config.ts';
import { MEAL_SLOTS } from '../../services/recommendations-service/src/domain/types.ts';
import { createOrdersDatabase } from '../../services/orders-service/src/database.ts';
import { createOrdersApp } from '../../services/orders-service/src/app.ts';
import { createPaymentsDatabase } from '../../services/payments-service/src/database.ts';
import { createPaymentsApp } from '../../services/payments-service/src/app.ts';
import { STRIPE_API_VERSION } from '../../services/payments-service/src/stripe.ts';
import { createNotificationsApp } from '../../services/notifications-service/src/app.ts';
import { migrateNotifications } from '../../services/notifications-service/src/database.ts';
import { NoopTransport } from '../../services/notifications-service/src/mail.ts';
import { createDeliveryApp } from '../../services/delivery-service/src/app.ts';
import { migrateDelivery } from '../../services/delivery-service/src/database.ts';
import { OrsClient } from '../../services/delivery-service/src/ors-client.ts';
import { loadOrsConfig } from '../../services/delivery-service/src/ors-config.ts';
import { planNearestNeighborRoute } from '../../services/delivery-service/src/route-planning.ts';
import { createGatewayApp } from '../../services/api-gateway/src/app.ts';

export function testDatabaseUrl(raw: string) {
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.pathname.endsWith('_test') ||
    url.search ||
    url.hash
  )
    throw new Error('Security fixture requires a local test database without options');
  return url;
}
export async function createSecurityFixture({
  scanRequestBudget,
}: { scanRequestBudget?: number } = {}) {
  if (
    scanRequestBudget !== undefined &&
    (!Number.isSafeInteger(scanRequestBudget) ||
      scanRequestBudget < 100 ||
      scanRequestBudget > 1000000)
  )
    throw new Error('Invalid isolated scanner request budget');
  const rateLimiterFactory: typeof createRedisRateLimiter = (options) =>
    createRedisRateLimiter({
      ...options,
      ...(scanRequestBudget === undefined ? {} : { max: scanRequestBudget }),
    });
  const url = testDatabaseUrl(
    process.env.TEST_DATABASE_URL ??
      'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
  );
  const run = randomUUID().replaceAll('-', '');
  const names = [
    'users',
    'menu',
    'recommendations',
    'orders',
    'payments',
    'notifications',
    'delivery',
  ] as const;
  const schemas = Object.fromEntries(names.map((name) => [name, `zap_${run}_${name}`]));
  const admin = new Pool({ connectionString: url.toString() });
  const redisPrefix = `zap-fixture:${run}:`;
  const redis = new Redis(
    process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380',
    {
      keyPrefix: redisPrefix,
      connectTimeout: 2000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    },
  );
  const servers: Server[] = [];
  const disconnect: Array<() => Promise<unknown>> = [];
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
    const results = await Promise.allSettled(disconnect.map((close) => close()));
    const errors: unknown[] = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    try {
      const keys = await redis.keys(`${redisPrefix}*`);
      if (keys.length) await redis.del(...keys.map((key) => key.slice(redisPrefix.length)));
    } catch (error) {
      errors.push(error);
    } finally {
      redis.disconnect();
    }
    // Redis failure must not skip deletion of our private PostgreSQL schemas.
    for (const schema of Object.values(schemas)) {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } catch (error) {
        errors.push(error);
      }
    }
    await admin.end();
    if (errors.length) throw new AggregateError(errors, 'Security fixture cleanup failed');
  }
  async function serve(app: Express) {
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    return `http://127.0.0.1:${address.port}`;
  }
  const schemaUrl = (name: (typeof names)[number]) => {
    const scoped = new URL(url);
    scoped.searchParams.set('schema', schemas[name]);
    return scoped.toString();
  };
  const pg = (name: (typeof names)[number]) => {
    const db = new Pool({
      connectionString: url.toString(),
      options: `-c search_path=${schemas[name]}`,
    });
    disconnect.push(() => db.end());
    return db;
  };
  try {
    for (const name of names) await admin.query(`CREATE SCHEMA "${schemas[name]}"`);
    for (const name of ['users', 'menu', 'recommendations', 'orders', 'payments'] as const) {
      const connection = await admin.connect();
      try {
        await connection.query(`SET search_path TO "${schemas[name]}"`);
        const directory = new URL(
          `../../services/${name}-service/prisma/migrations/`,
          import.meta.url,
        );
        for (const file of (await readdir(directory, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name)))
          await connection.query(
            await readFile(new URL(`${file.name}/migration.sql`, directory), 'utf8'),
          );
      } finally {
        await connection.query('RESET search_path');
        connection.release();
      }
    }
    const usersDb = new UsersDatabase({
      adapter: new PrismaPg(
        { connectionString: url.toString(), options: `-c search_path=${schemas.users}` },
        { schema: schemas.users },
      ),
    });
    const menuDb = createMenuDatabase(schemaUrl('menu'));
    const recsDb = createRecommendationsDatabase(schemaUrl('recommendations'));
    const ordersDb = createOrdersDatabase(schemaUrl('orders'));
    const paymentsDb = createPaymentsDatabase(schemaUrl('payments'));
    disconnect.push(
      () => usersDb.$disconnect(),
      () => menuDb.$disconnect(),
      () => recsDb.$disconnect(),
      () => ordersDb.$disconnect(),
      () => paymentsDb.$disconnect(),
    );
    const notificationsDb = pg('notifications'),
      deliveryDb = pg('delivery');
    await migrateNotifications(notificationsDb);
    await migrateDelivery(deliveryDb);
    const jwtSecret = randomBytes(32).toString('hex'),
      serviceToken = randomBytes(32).toString('hex');
    const config = {
      port: 0,
      serviceName: 'security-fixture',
      nodeEnv: 'test',
      logLevel: 'silent',
      databaseUrl: '',
      redisUrl: '',
      jwtSecret,
      serviceToken,
      allowedOrigins: [],
      jsonBodyLimit: '100kb',
      bcryptRounds: 12,
      refreshTokenDays: 7,
      snapshotTtlSeconds: 30,
    };
    const logger = { info() {}, error() {}, warn() {} };
    const ids = { client: randomUUID(), admin: randomUUID(), courier: randomUUID() };
    const passwordHash = await bcrypt.hash(randomBytes(24).toString('hex'), 12);
    for (const [name, id] of Object.entries(ids))
      await usersDb.user.create({
        data: {
          id,
          email: `${name}-${run}@example.test`,
          firstName: 'Test',
          lastName: name,
          passwordHash,
          role: name.toUpperCase() as 'CLIENT' | 'ADMIN' | 'COURIER',
        },
      });
    const tokens = Object.fromEntries(
      Object.entries(ids).map(([name, id]) => [
        name,
        issueAccessToken({ id, role: name.toUpperCase() }, jwtSecret),
      ]),
    ) as Record<keyof typeof ids, string>;
    const targets = new Set<string>();
    const localFetch: typeof fetch = (input, init) => {
      const target = new URL(input instanceof Request ? input.url : String(input));
      if (!targets.has(target.origin))
        throw new Error('External network access is disabled in the security fixture');
      return fetch(input, { ...init, redirect: 'error' });
    };
    const protection = createLoginProtection(redis, rateLimiterFactory),
      router = Router();
    router.use(await createAuthRouter(usersDb, config, logger, protection));
    router.use(createPasswordRouter(usersDb, config, protection));
    router.use(createProfileRouter(usersDb, config, logger));
    const users = await serve(createUsersApp({ config, authRouter: router, logger }));
    targets.add(users);
    const menu = await serve(
      createMenuApp({
        config,
        menuRouter: createMenuRouter({ db: menuDb, redis, config, logger }),
        logger,
      }),
    );
    targets.add(menu);
    let aiProviderCalls = 0;
    const recommendations = await serve(
      createRecommendationsApp({
        db: recsDb,
        redis,
        config: { ...config, usersUrl: users, menuUrl: menu },
        fetchImpl: localFetch,
        rateLimiterFactory,
        aiProvider: {
          async complete() {
            aiProviderCalls++;
            return {
              text: 'Kontrolowana odpowiedź środowiska testowego.',
              model: 'security-fixture',
              tokensUsed: 0,
              latencyMs: 0,
            };
          },
        },
      }),
    );
    targets.add(recommendations);
    const orders = await serve(
      createOrdersApp({
        db: ordersDb,
        config: { ...config, usersUrl: users, recommendationsUrl: recommendations },
        fetchImpl: localFetch,
      }),
    );
    targets.add(orders);
    const unavailable = async (): Promise<never> => {
      throw new ServiceUnavailableError('Controlled Stripe outage in security fixture');
    };
    const payments = await serve(
      createPaymentsApp({
        db: paymentsDb,
        redis,
        config: {
          ...config,
          ordersUrl: orders,
          stripeSecretKey: 'unused',
          webhookSecret: `whsec_${randomBytes(32).toString('hex')}`,
          successUrl: 'http://fixture.test/success',
          cancelUrl: 'http://fixture.test/cancel',
        },
        rateLimiterFactory,
        stripe: { create: unavailable, retrieve: unavailable },
        fetchImpl: localFetch,
        logger,
      }),
    );
    targets.add(payments);
    const notifications = await serve(
      createNotificationsApp({
        db: notificationsDb,
        transport: new NoopTransport(),
        serviceToken,
        jwtSecret,
        pingRedis: () => redis.ping(),
      }),
    );
    targets.add(notifications);
    const ors = new OrsClient(loadOrsConfig({ ORS_MOCK: 'true' }), redis, {
      fetchImpl: unavailable,
    });
    const delivery = await serve(
      createDeliveryApp({
        db: deliveryDb,
        jwtSecret,
        pingRedis: () => redis.ping(),
        apiDependencies: {
          ors,
          serviceToken,
          usersUrl: users,
          ordersUrl: orders,
          depot: [21, 52],
          fetchImpl: localFetch,
        },
      }),
    );
    targets.add(delivery);
    const gateway = await serve(
      createGatewayApp({
        rateLimiterFactory,
        redis,
        logger,
        config: {
          ...config,
          healthTimeoutMs: 2000,
          services: { users, menu, recommendations, orders, payments, notifications, delivery },
        },
        fetchImpl: localFetch,
      }),
    );
    await usersDb.nutritionProfile.create({
      data: {
        userId: ids.client,
        sex: 'MALE',
        birthDate: new Date('1995-01-01'),
        heightCm: 180,
        weightKg: 80,
        activityLevel: 'MODERATE',
        goal: 'MAINTENANCE',
        bmr: 1600,
        tdee: 2000,
        targetCalories: 2000,
        targetProteinG: 100,
        targetCarbsG: 250,
        targetFatG: 50,
        weeklyBudgetPln: 70000,
      },
    });
    const address = await usersDb.address.create({
      data: {
        userId: ids.client,
        street: 'Testowa 1',
        city: 'Warszawa',
        postalCode: '00-001',
        latitude: 52,
        longitude: 21,
        verificationStatus: 'VERIFIED',
        isDefault: true,
      },
    });
    await menuDb.ingredient.create({
      data: {
        code: 'fixture-base',
        name: 'Składnik testowy',
        caloriesPer100g: 400,
        proteinPer100g: 20,
        carbsPer100g: 50,
        fatPer100g: 10,
        source: 'security-fixture',
      },
    });
    const meals: Awaited<ReturnType<typeof createMeal>>[] = [];
    const variants = Math.ceil(7 / DEFAULT_OPTIMIZER_RULES.maximumMealRepeats);
    for (const category of MEAL_SLOTS)
      for (let variant = 0; variant < variants; variant++)
        meals.push(
          await createMeal(menuDb, {
            name: `${category} ${variant}`,
            description: 'Posiłek środowiska testowego.',
            category,
            calories: 400,
            proteinG: 20,
            carbsG: 50,
            fatG: 10,
            pricePln: 1000,
            weightG: 100,
            ingredients: [{ code: 'fixture-base', amountG: 100 }],
          }),
        );
    const future = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
    const planInput: Parameters<typeof saveGeneratedPlan>[1] = {
      userId: ids.client,
      weekStart: future,
      profileVersion: 1,
      menuVersion: await getMenuVersion(menuDb),
      configurationId: 'security-fixture',
      poolSeed: 'fixture',
      algorithm: 'GREEDY',
      solveTimeMs: 1,
      rules: structuredClone(DEFAULT_OPTIMIZER_RULES),
      profile: {
        targetCalories: 2000,
        targetProteinG: 100,
        targetCarbsG: 250,
        targetFatG: 50,
        weeklyBudgetPln: 70000,
        excludedAllergens: [],
      },
      candidate: {
        days: Array.from({ length: 7 }, (_, day) => ({
          day: day + 1,
          items: MEAL_SLOTS.map((slot, index) => ({
            slot,
            meal: {
              ...meals[index * variants + (day % variants)],
              allergenCodes: [],
              ingredientCodes: ['fixture-base'],
            },
          })),
        })),
      },
    };
    const plan = await saveGeneratedPlan(recsDb, planInput);
    await recsDb.mealPlan.update({
      where: { id: plan.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    const orderResponse = await fetch(gateway + '/api/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.client}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify({ mealPlanId: plan.id, addressId: address.id }),
    });
    if (orderResponse.status !== 201)
      throw new Error(
        `Fixture order setup failed: ${orderResponse.status} ${(await orderResponse.json()).error?.code}`,
      );
    const order = (await orderResponse.json()).data;
    const payment = await paymentsDb.payment.create({
      data: {
        orderId: order.id,
        userId: ids.client,
        sessionExpiresAt: new Date(Date.now() + 3600000),
        stripeCreateKey: randomUUID(),
        stripeApiVersion: STRIPE_API_VERSION,
        sessionCreateRequest: {},
        sessionCreateHash: 'fixture',
        creationRetryUntil: new Date(Date.now() + 1800000),
        amountPln: order.totalPln,
      },
    });
    const conversation = await recsDb.aiConversation.create({
      data: { userId: ids.client, disclosureVersion: 'groq-v1', externalAcceptedAt: new Date() },
    });
    const notificationId = randomUUID();
    await notificationsDb.query(
      'INSERT INTO "Notification" (id,recipient,subject,transport,status) VALUES ($1,$2,$3,$4,$5)',
      [notificationId, 'fixture@example.test', 'Wiadomość testowa', 'noop', 'FAILED'],
    );
    const today = new Date().toISOString().slice(0, 10),
      deliveryId = randomUUID();
    // A separate historical order supplies today's route. The newly placed future
    // order remains PENDING_PAYMENT, consistent with its CREATED payment.
    const routeOrder = await ordersDb.order.create({
      data: {
        userId: ids.client,
        mealPlanId: randomUUID(),
        orderNumber: `FIXTURE-${run}`,
        idempotencyKey: randomUUID(),
        requestHash: 'historical-route-fixture',
        status: 'OUT_FOR_DELIVERY',
        subtotalPln: 35000,
        totalPln: 35000,
        startDate: new Date(`${today}T00:00:00Z`),
        endDate: new Date(new Date(`${today}T00:00:00Z`).getTime() + 6 * 86400000),
        addressSnapshot: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
        offerSnapshot: { fixture: 'historical-route' },
        checkoutStartedAt: new Date(Date.now() - 72 * 3600000),
        createdAt: new Date(Date.now() - 72 * 3600000),
      },
    });
    await deliveryDb.query(
      'INSERT INTO "DeliveryOrder" ("orderId","userId",status) VALUES ($1,$2,\'CONFIRMED\')',
      [routeOrder.id, ids.client],
    );
    await deliveryDb.query(
      'INSERT INTO "Delivery" (id,"orderId","userId","deliveryDate",address,latitude,longitude,"geocodingStatus","timeWindowFrom","timeWindowTo") VALUES ($1,$2,$3,$4,$5,52,21,\'VERIFIED\',\'06:00\',\'10:00\')',
      [
        deliveryId,
        routeOrder.id,
        ids.client,
        today,
        { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
      ],
    );
    const planned = await planNearestNeighborRoute(deliveryDb, ors, {
      courierId: ids.courier,
      date: today,
      departureAt: today + 'T06:00:00Z',
      depot: [21, 52],
      deliveryIds: [deliveryId],
    });
    const stop = (
      await deliveryDb.query(
        'SELECT id FROM "RouteStop" WHERE "routeId"=$1 ORDER BY sequence LIMIT 1',
        [planned.route.id],
      )
    ).rows[0];
    return {
      gateway,
      tokens,
      ids,
      databaseSchemas: Object.values(schemas),
      get aiProviderCalls() {
        return aiProviderCalls;
      },
      async newActor(role: 'CLIENT' | 'ADMIN' | 'COURIER') {
        const id = randomUUID(),
          password = randomBytes(24).toString('hex'),
          email = `${id}@manual.example.test`;
        await usersDb.user.create({
          data: {
            id,
            email,
            passwordHash: await bcrypt.hash(password, 12),
            firstName: 'Manual',
            lastName: role,
            role,
          },
        });
        return { id, email, password, token: issueAccessToken({ id, role }, jwtSecret) };
      },
      async newAcceptedPlan() {
        const saved = await saveGeneratedPlan(recsDb, structuredClone(planInput));
        return recsDb.mealPlan.update({
          where: { id: saved.id },
          data: { status: 'ACCEPTED', acceptedAt: new Date() },
        });
      },
      resources: {
        addressId: address.id,
        mealId: meals[0].id,
        planId: plan.id,
        orderId: order.id,
        paymentId: payment.id,
        conversationId: conversation.id,
        notificationId,
        routeId: planned.route.id,
        stopId: stop.id as string,
        date: today,
        futureDate: future,
      },
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Fixture startup and cleanup failed');
    }
    throw error;
  }
}
