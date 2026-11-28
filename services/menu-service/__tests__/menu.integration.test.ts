import { issueAccessToken } from '@nutriplan/common';
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { publishMenuEvents } from '../src/outbox.ts';
import Redis from 'ioredis';
import request from 'supertest';
import { createMenuApp } from '../src/app.ts';
import { createMenuDatabase } from '../src/database.ts';
import { loadMenuSnapshot } from '../src/menu/snapshot.ts';
import { createMenuRouter } from '../src/menu/routes.ts';

const databaseUrl =
  process.env.TEST_MENU_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test?schema=menu';
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380';
const jwtSecret = 'menu-integration-jwt-secret-at-least-32-characters';
const serviceToken = 'menu-integration-service-token-at-least-32-characters';
const logger = { error() {}, info() {}, warn() {} };
const db = createMenuDatabase(databaseUrl);
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
const config = {
  allowedOrigins: ['http://localhost:5173'],
  jsonBodyLimit: '1mb',
  jwtSecret,
  serviceToken,
  snapshotTtlSeconds: 300,
};
const app = createMenuApp({
  config,
  logger,
  menuRouter: createMenuRouter({ db, redis, config, logger }),
  readinessCheck: async () => {
    await db.$queryRaw`SELECT 1`;
    await redis.ping();
  },
});
const adminToken = issueAccessToken(
  { id: '00000000-0000-4000-8000-000000000001', role: 'ADMIN' },
  jwtSecret,
);
const clientToken = issueAccessToken(
  { id: '00000000-0000-4000-8000-000000000002', role: 'CLIENT' },
  jwtSecret,
);

const mealBody = {
  slug: 'integration-rice-bowl',
  name: 'Integration rice bowl',
  description: 'A complete integration test meal with one measured ingredient',
  category: 'LUNCH',
  pricePln: 1500,
  weightG: 250,
  calories: 200,
  proteinG: 25,
  carbsG: 25,
  fatG: 0,
  fiberG: 5,
  dietTags: ['VEGAN', 'GLUTEN_FREE', 'LACTOSE_FREE'],
  allergenCodes: ['GLUTEN'],
  ingredients: [{ code: 'integration-base', amountG: 250 }],
  source: 'Integration fixture',
};

async function clearDatabase() {
  await db.meal.deleteMany();
  await db.outboxEvent.deleteMany();
  await db.ingredient.deleteMany();
  await db.mealPriceHistory.deleteMany();
  await db.menuState.update({ where: { id: 1 }, data: { version: 1 } });
  await redis.flushdb();
  await db.ingredient.create({
    data: {
      code: 'integration-base',
      name: 'Integration base ingredient',
      caloriesPer100g: 80,
      proteinPer100g: 10,
      carbsPer100g: 10,
      fatPer100g: 0,
      fiberPer100g: 2,
      source: 'Integration fixture',
    },
  });
}

async function createFixture() {
  return request(app)
    .post('/api/v1/admin/meals')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(mealBody)
    .expect(201);
}

beforeEach(clearDatabase);

afterAll(async () => {
  await Promise.allSettled([db.$disconnect(), redis.quit()]);
});

describe('menu database and admin API', () => {
  it('contains the complete 14-entry EU allergen dictionary', async () => {
    expect(await db.allergen.count()).toBe(14);
  });

  it('requires ADMIN and rejects inconsistent nutrition', async () => {
    await request(app)
      .post('/api/v1/admin/meals')
      .set('Authorization', `Bearer ${clientToken}`)
      .send(mealBody)
      .expect(403);
    await request(app)
      .post('/api/v1/admin/meals')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...mealBody, proteinG: 40, carbsG: 0, fatG: 30 })
      .expect(400)
      .expect(({ body }) => expect(body.error.code).toBe('VALIDATION_ERROR'));
  });

  it('creates a meal and recalculates denormalized nutrition when grams change', async () => {
    const created = await createFixture();
    const id = created.body.data.id as string;
    const beforeMeal = await db.meal.findUniqueOrThrow({ where: { id } });
    const beforeMenu = await db.menuState.findUniqueOrThrow({ where: { id: 1 } });

    await db.mealIngredient.update({
      where: {
        mealId_ingredientId: { mealId: id, ingredientId: created.body.data.ingredients[0].id },
      },
      data: { amountG: 300 },
    });
    const afterMeal = await db.meal.findUniqueOrThrow({ where: { id } });
    const afterMenu = await db.menuState.findUniqueOrThrow({ where: { id: 1 } });
    expect(afterMeal.weightG).toBe(300);
    expect(afterMeal.calories).toBe(240);
    expect(Number(afterMeal.proteinG)).toBe(30);
    expect(afterMeal.version).toBeGreaterThan(beforeMeal.version);
    expect(afterMenu.version).toBeGreaterThan(beforeMenu.version);
  });

  it('soft-deletes meals and records price history', async () => {
    const created = await createFixture();
    const id = created.body.data.id as string;
    await request(app)
      .patch(`/api/v1/admin/meals/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pricePln: 1750 })
      .expect(200);
    const history = await db.mealPriceHistory.findFirstOrThrow({ where: { mealId: id } });
    expect({ old: history.oldPricePln, next: history.newPricePln }).toEqual({
      old: 1500,
      next: 1750,
    });

    await request(app)
      .delete(`/api/v1/admin/meals/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(204);
    expect((await db.meal.findUniqueOrThrow({ where: { id } })).isAvailable).toBe(false);
    await request(app).get(`/api/v1/meals/${id}`).expect(404);
  });

  it('lists unavailable meals and dictionaries only for ADMIN', async () => {
    const created = await createFixture();
    await request(app)
      .delete(`/api/v1/admin/meals/${created.body.data.id}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(204);
    const outboxBeforeReads = await db.outboxEvent.count();
    for (const path of ['/api/v1/admin/meals', '/api/v1/admin/meals/dictionaries']) {
      await request(app).get(path).expect(401);
      await request(app).get(path).auth(clientToken, { type: 'bearer' }).expect(403);
    }
    const all = await request(app)
      .get('/api/v1/admin/meals')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(all.body.data).toHaveLength(1);
    expect(all.body.data[0].isAvailable).toBe(false);
    await request(app)
      .get('/api/v1/admin/meals?available=true')
      .auth(adminToken, { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => expect(body.data).toHaveLength(0));
    const dictionary = await request(app)
      .get('/api/v1/admin/meals/dictionaries')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(dictionary.body.data.ingredients[0]).toMatchObject({
      code: 'integration-base',
      proteinPer100g: 10,
    });
    expect(dictionary.body.data.allergens).toHaveLength(14);
    expect(await db.outboxEvent.count()).toBe(outboxBeforeReads);
  });

  it('denies all menu mutations and administrator reads to CLIENT and COURIER', async () => {
    const created = await createFixture(),
      id = created.body.data.id;
    const before = await db.meal.findUniqueOrThrow({ where: { id } });
    const eventsBefore = await db.outboxEvent.count();
    for (const role of ['CLIENT', 'COURIER']) {
      const access = issueAccessToken(
        { id: '00000000-0000-4000-8000-000000000002', role: role },
        jwtSecret,
      );
      for (const path of ['/api/v1/admin/meals', '/api/v1/admin/meals/dictionaries'])
        await request(app).get(path).auth(access, { type: 'bearer' }).expect(403);
      await request(app)
        .post('/api/v1/admin/meals')
        .auth(access, { type: 'bearer' })
        .send(mealBody)
        .expect(403);
      await request(app)
        .post('/api/v1/admin/meals/import')
        .auth(access, { type: 'bearer' })
        .send({ csv: 'name' })
        .expect(403);
      await request(app)
        .post('/api/v1/admin/meals/import/preview')
        .auth(access, { type: 'bearer' })
        .send({ csv: 'name' })
        .expect(403);
      await request(app)
        .patch(`/api/v1/admin/meals/${id}`)
        .auth(access, { type: 'bearer' })
        .send({ name: 'Forbidden change' })
        .expect(403);
      await request(app)
        .patch(`/api/v1/admin/meals/${id}/availability`)
        .auth(access, { type: 'bearer' })
        .send({ isAvailable: false })
        .expect(403);
      await request(app)
        .patch('/api/v1/admin/meals/availability')
        .auth(access, { type: 'bearer' })
        .send({ ids: [id], isAvailable: false })
        .expect(403);
      await request(app)
        .delete(`/api/v1/admin/meals/${id}`)
        .auth(access, { type: 'bearer' })
        .expect(403);
    }
    expect(await db.meal.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await db.outboxEvent.count()).toBe(eventsBefore);
    await request(app).get(`/api/v1/meals/${id}`).expect(200);
  });
  it('imports 150 valid CSV rows and returns a row-level report', async () => {
    const header =
      'slug,name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,fiberG,prepTimeMin,dietTags,allergens,ingredients,source,sourceUrl,isAvailable';
    const rows = Array.from({ length: 150 }, (_, index) =>
      [
        `imported-meal-${index + 1}`,
        `Imported meal ${index + 1}`,
        'A complete and valid meal imported in the integration test',
        'LUNCH',
        '1500',
        '250',
        '200',
        '25',
        '25',
        '0',
        '5',
        '15',
        'VEGAN;GLUTEN_FREE;LACTOSE_FREE',
        '',
        'integration-base:250',
        'Integration fixture',
        '',
        'true',
      ].join(','),
    );
    const csv = `${header}\n${rows.join('\n')}\n`;
    await request(app)
      .post('/api/v1/admin/meals/import/preview')
      .auth(clientToken, { type: 'bearer' })
      .send({ csv })
      .expect(403);
    const version = await db.menuState.findUniqueOrThrow({ where: { id: 1 } });
    await request(app)
      .post('/api/v1/admin/meals/import/preview')
      .auth(adminToken, { type: 'bearer' })
      .send({ csv })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ total: 150, valid: 150, failed: 0, errors: [] });
        expect(body.items).toHaveLength(10);
      });
    expect(await db.meal.count()).toBe(0);
    expect((await db.menuState.findUniqueOrThrow({ where: { id: 1 } })).version).toBe(
      version.version,
    );
    const mixed = `${header}\n${rows[0]}\n${rows[0]}\n${rows[1].replace('integration-base:250', 'missing-code:250')}\n`;
    await request(app)
      .post('/api/v1/admin/meals/import/preview')
      .auth(adminToken, { type: 'bearer' })
      .send({ csv: mixed })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ total: 3, valid: 1, failed: 2 });
        expect(body.errors.map((error: { row: number }) => error.row)).toEqual([3, 4]);
      });
    await request(app)
      .post('/api/v1/admin/meals/import/preview')
      .auth(adminToken, { type: 'bearer' })
      .send({ csv: 'a,b\nc,d,e' })
      .expect(400);
    await request(app)
      .post('/api/v1/admin/meals/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'text/csv')
      .send(`${header}\n${rows.join('\n')}\n`)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ total: 150, imported: 150, failed: 0, errors: [] });
      });
    expect(await db.meal.count()).toBe(150);
  });
});

describe('public and internal menu API', () => {
  it('combines paginated text search with category, nutrition, diet and price filters', async () => {
    await createFixture();
    const filters =
      'q=ingredient&category=LUNCH&maxCalories=300&minProtein=20&maxPrice=1600&dietTags=VEGAN&page=1&limit=12';
    const response = await request(app).get(`/api/v1/meals?${filters}`).expect(200);
    expect(response.body.meta).toMatchObject({ total: 1, totalPages: 1, page: 1 });
    expect(response.body.data[0].slug).toBe(mealBody.slug);
    await request(app)
      .get(`/api/v1/meals?${filters.replace('LUNCH', 'BREAKFAST')}`)
      .expect(200)
      .expect(({ body }) => expect(body.meta.total).toBe(0));
    await request(app)
      .get('/api/v1/meals?q=not-present-in-catalog')
      .expect(200)
      .expect(({ body }) => expect(body.meta.total).toBe(0));
    await request(app).get('/api/v1/meals?q=').expect(400);
    await request(app).get('/api/v1/meals?q=a&q=b').expect(400);
  });
  it('paginates recipes after filtering portions and keeps independent meals addressable', async () => {
    const legacy = (await createFixture()).body.data;
    for (const [label, price] of [
      ['small', 1200],
      ['large', 1900],
    ] as const) {
      await request(app)
        .post('/api/v1/admin/meals')
        .auth(adminToken, { type: 'bearer' })
        .send({
          ...mealBody,
          slug: 'bowl-' + label,
          name: 'Bowl ' + label,
          recipeKey: 'bowl',
          portionLabel: label,
          pricePln: price,
        })
        .expect(201);
    }
    const url = '/api/v1/meals?groupBy=recipe&limit=1';
    const first = (await request(app).get(url).expect(200)).body;
    expect(first.meta).toMatchObject({ total: 2, totalPages: 2 });
    expect(first.data[0].portions).toHaveLength(2);
    const filtered = (
      await request(app)
        .get(url + '&maxPrice=1500')
        .expect(200)
    ).body;
    expect(
      filtered.data[0].portions.map((meal: { portionLabel: string }) => meal.portionLabel),
    ).toEqual(['small']);
    const second = (
      await request(app)
        .get(url + '&page=2')
        .expect(200)
    ).body;
    expect(second.data[0].portions).toMatchObject([{ id: legacy.id, recipeKey: null }]);
    await request(app)
      .get('/api/v1/meals/' + legacy.id)
      .expect(200);
  });

  it('filters excluded allergens and rejects malformed filters with 400', async () => {
    await createFixture();
    await request(app)
      .get('/api/v1/meals?excludeAllergens=GLUTEN')
      .expect(200)
      .expect(({ body }) => expect(body.data).toEqual([]));
    await request(app)
      .get('/api/v1/meals?maxCalories=not-a-number')
      .expect(400)
      .expect(({ body }) => expect(body.error.code).toBe('VALIDATION_ERROR'));
  });

  it('searches ingredients with PostgreSQL full-text search and handles symbols safely', async () => {
    await createFixture();
    await request(app)
      .get('/api/v1/meals/search?q=ingredient')
      .expect(200)
      .expect(({ body }) => expect(body.data[0].slug).toBe(mealBody.slug));
    await request(app)
      .get(`/api/v1/meals/search?q=${encodeURIComponent("'&|:*!()")}`)
      .expect(200)
      .expect(({ body }) => expect(body.data).toEqual([]));
  });

  it('loads the complete snapshot in one SQL query and caches the versioned response', async () => {
    await createFixture();
    const query = jest.spyOn(db, '$queryRaw');
    const snapshot = await loadMenuSnapshot(db, true);
    expect(snapshot.meals).toHaveLength(1);
    expect(query).toHaveBeenCalledTimes(1);
    query.mockRestore();

    await request(app).get('/internal/meals').expect(401);
    const first = await request(app)
      .get('/internal/meals')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    expect(first.body.meals).toHaveLength(1);
    expect(first.body.meals[0].ingredients).toHaveLength(1);
    expect(await redis.keys('menu:snapshot:*')).toHaveLength(1);
    const second = await request(app)
      .get('/internal/meals')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    expect(second.body).toEqual(first.body);
  });

  it('always reads the current catalog version from PostgreSQL', async () => {
    const initial = await request(app)
      .get('/internal/meals/version')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    await createFixture();
    const changed = await request(app)
      .get('/internal/meals/version')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    expect(changed.body.menuVersion).toBeGreaterThan(initial.body.menuVersion);
  });

  it('stores and publishes complete menu.updated envelopes from the PostgreSQL trigger', async () => {
    const created = await createFixture();
    const saved = await db.outboxEvent.findFirstOrThrow({
      where: { aggregateId: created.body.data.id },
    });
    const envelope = eventEnvelopeSchema.parse(saved.payload);
    expect(envelope).toMatchObject({
      eventId: saved.id,
      type: 'menu.updated',
      producer: 'menu-service',
      payload: { mealId: created.body.data.id },
    });
    await publishMenuEvents(db, redis);
    const messages = await redis.xrange('events:menu.updated', '-', '+');
    expect(JSON.parse(messages[0][1][1])).toEqual(saved.payload);
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: saved.id } })).status).toBe(
      'PUBLISHED',
    );
  });

  it('upgrades a legacy menu payload once while preserving its original event identity and timestamp', async () => {
    const id = randomUUID();
    const createdAt = new Date('2026-11-01T12:34:56.123Z');
    await db.outboxEvent.create({
      data: {
        id,
        type: 'menu.updated',
        aggregateId: randomUUID(),
        sequence: 1,
        createdAt,
        payload: { mealId: randomUUID(), menuVersion: 1 },
      },
    });
    const schema = new URL(databaseUrl).searchParams.get('schema') ?? 'public';
    if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error('Invalid test schema');
    const connection = new pg.Client({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
    });
    const sql = await readFile(
      new URL('../prisma/migrations/202611110001_event_envelopes/migration.sql', import.meta.url),
      'utf8',
    );
    await connection.connect();
    try {
      await connection.query(sql);
      const first = eventEnvelopeSchema.parse(
        (await db.outboxEvent.findUniqueOrThrow({ where: { id } })).payload,
      );
      expect(first.eventId).toBe(id);
      expect(first.occurredAt).toBe(createdAt.toISOString());
      await connection.query(sql);
      expect((await db.outboxEvent.findUniqueOrThrow({ where: { id } })).payload).toEqual(first);
    } finally {
      await connection.end();
    }
  });

  it('invalidates the snapshot immediately after availability changes', async () => {
    const created = await createFixture();
    const before = await request(app)
      .get('/internal/meals')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    expect(before.body.meals).toHaveLength(1);

    await request(app)
      .patch(`/api/v1/admin/meals/${created.body.data.id}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false })
      .expect(200);
    const after = await request(app)
      .get('/internal/meals')
      .set('X-Service-Token', serviceToken)
      .expect(200);
    expect(after.body.menuVersion).toBeGreaterThan(before.body.menuVersion);
    expect(after.body.meals).toEqual([]);
  });
});

it('stores hostile-looking text as inert values and rejects invalid writes without partial effects', async () => {
  await createFixture();
  const name = "' OR 1=1-- <script>alert(1)</script> 🥗";
  const created = await request(app)
    .post('/api/v1/admin/meals')
    .auth(adminToken, { type: 'bearer' })
    .send({ ...mealBody, slug: 'audit-literal-text', name })
    .expect(201);
  const id = created.body.data.id;
  expect(created.body.data.name).toBe(name);
  const search = await request(app).get('/api/v1/meals').query({ q: "' OR 1=1--" }).expect(200);
  expect(search.body.data.map((meal: { id: string }) => meal.id)).toEqual([id]);
  const before = await db.meal.findUniqueOrThrow({ where: { id } }),
    events = await db.outboxEvent.count();
  for (const change of [
    { role: 'ADMIN' },
    { pricePln: -1 },
    { pricePln: 1.5 },
    { imageUrl: 'not-a-url' },
    { imageUrl: 'javascript:alert(1)' },
    { sourceUrl: 'file:///etc/passwd' },
    { name: 'nul\0name' },
  ])
    await request(app)
      .patch(`/api/v1/admin/meals/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send(change)
      .expect(400);
  expect(await db.meal.findUniqueOrThrow({ where: { id } })).toEqual(before);
  expect(await db.outboxEvent.count()).toBe(events);
  expect(await db.meal.count()).toBe(2);
});

it('rejects ambiguous CSV headers and reports invalid row values without inserting meals', async () => {
  const post = (csv: string) =>
    request(app)
      .post('/api/v1/admin/meals/import')
      .auth(adminToken, { type: 'bearer' })
      .send({ csv });
  const header =
    'name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,ingredients,isAvailable';
  const row =
    'Audited meal,A complete valid meal description,LUNCH,1500,250,200,25,25,0,integration-base:250,true';
  await post(header + ',name\n' + row + ',duplicate').expect(400);
  await post(header + ',unknown\n' + row + ',value').expect(400);
  await post(header + '\n' + Array(501).fill(row).join('\n')).expect(400);
  for (const invalid of [
    row.replace('1500', '1e999'),
    row.replace('1500', ''),
    row.replace(',true', ',banana'),
  ]) {
    const response = await post(header + '\n' + invalid).expect(200);
    expect(response.body).toMatchObject({ imported: 0, failed: 1 });
  }
  expect(await db.meal.count()).toBe(0);
  expect(await db.outboxEvent.count()).toBe(0);
});

it.each(['categories', 'allergens'])(
  'serves the public %s dictionary and enforces its origin boundary',
  async (dictionary) => {
    const response = await request(app).get(`/api/v1/meals/${dictionary}`).expect(200);
    expect(Array.isArray(response.body.data)).toBe(true);
    if (dictionary === 'allergens') {
      expect(response.body.data).toHaveLength(14);
      expect(response.body.data.some((entry: { code: string }) => entry.code === 'MILK')).toBe(
        true,
      );
    } else expect(response.body.data).toContain('LUNCH');
    await request(app)
      .get(`/api/v1/meals/${dictionary}`)
      .set('Origin', 'https://untrusted.example')
      .expect(403);
  },
);
it('updates a selected batch atomically and removes unavailable meals from the public offer', async () => {
  const created = await createFixture();
  const id = created.body.data.id;
  const updated = await request(app)
    .patch('/api/v1/admin/meals/availability')
    .auth(adminToken, { type: 'bearer' })
    .send({ ids: [id], isAvailable: false })
    .expect(200);
  expect(updated.body.updated).toBe(1);
  expect((await db.meal.findUniqueOrThrow({ where: { id } })).isAvailable).toBe(false);
  await request(app).get(`/api/v1/meals/${id}`).expect(404);
});
it('rejects a search term below the documented minimum length', async () => {
  const result = await request(app).get('/api/v1/meals/search?q=x').expect(400);
  expect(result.body.error.code).toBe('VALIDATION_ERROR');
});
