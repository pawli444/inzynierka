import { resetDatabase, testDatabase, userFactory, authToken } from '@nutriplan/testing';
import request from 'supertest';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { createUsersDatabase } from '../src/database.ts';
import { createProfileRouter } from '../src/nutrition/routes.ts';
import { createUsersApp } from '../src/app.ts';
import type { UsersConfig } from '../src/config/env.ts';
const db = createUsersDatabase(
  process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
);
const isolation = testDatabase();
const config = {
  jwtSecret: 'test-only-jwt-secret-0123456789abcdef',
  serviceToken: 'test-only-service-token-0123456789',
  allowedOrigins: ['http://localhost:5173'],
  jsonBodyLimit: '100kb',
} as UsersConfig;
const userId = randomUUID(),
  otherId = randomUUID(),
  adminId = randomUUID();
const token = (id: string, role: 'CLIENT' | 'ADMIN' | 'COURIER' = 'CLIENT') =>
  authToken(role, id, config.jwtSecret);
const profile = {
  sex: 'MALE',
  birthDate: '1995-06-15',
  heightCm: 180,
  weightKg: 80,
  activityLevel: 'MODERATE',
  goal: 'MAINTENANCE',
};
const logger = { info() {}, error() {} };
const router = Router();
router.use(createProfileRouter(db, config, logger));
const app = createUsersApp({ config, authRouter: router, logger });
const send = (
  method: 'get' | 'post' | 'patch' | 'put' | 'delete',
  path: string,
  id = userId,
  role: 'CLIENT' | 'ADMIN' | 'COURIER' = 'CLIENT',
) => request(app)[method](`/api/v1${path}`).auth(token(id, role), { type: 'bearer' });
beforeEach(async () => {
  await resetDatabase(isolation);
  for (const id of [userId, otherId, adminId])
    await db.user.create({
      data: {
        ...userFactory({ id, role: id === adminId ? 'ADMIN' : 'CLIENT' }),
        passwordHash: 'unused',
      },
    });
});
it('stores favorites without a profile and exposes only the owner’s preferences to recommendations', async () => {
  const path = '/users/me/favorite-meals';
  const first = randomUUID();
  const second = randomUUID();
  await request(app).get(`/api/v1${path}`).expect(401);
  await send('put', path).send({ mealId: first, favorite: 'false' }).expect(400);
  await Promise.all(
    [first, second].map((mealId) => send('put', path).send({ mealId, favorite: true }).expect(200)),
  );
  const own = await send('get', path).expect(200);
  expect(new Set(own.body.data)).toEqual(new Set([first, second]));
  expect((await send('get', path, otherId).expect(200)).body.data).toEqual([]);
  await send('post', '/users/me/profile').send(profile).expect(201);
  await send('put', path).send({ mealId: first, favorite: false }).expect(200);
  await send('put', path).send({ mealId: first, favorite: false }).expect(200);
  const internal = await request(app)
    .get(`/internal/users/${userId}/nutrition-profile`)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(internal.body.data.preferredMealIds).toEqual([second]);
  expect(internal.body.data.profileVersion).toBe(1);
});
it('exposes authenticated calculation settings matching the server formula', async () => {
  await request(app).get('/api/v1/users/me/profile/config').expect(401);
  const response = await send('get', '/users/me/profile/config').expect(200);
  expect(response.body.data).toEqual({
    bmrFormula: 'MIFFLIN_ST_JEOR',
    mealsPerDay: 5,
    defaultWeeklyBudgetPln: 70000,
  });
  const alternative = createUsersApp({
    config,
    authRouter: createProfileRouter(db, { ...config, bmrFormula: 'HARRIS_BENEDICT' }, logger),
    logger,
  });
  const result = await request(alternative)
    .get('/api/v1/users/me/profile/config')
    .auth(token(userId), { type: 'bearer' })
    .expect(200);
  expect(result.body.data.bmrFormula).toBe('HARRIS_BENEDICT');
  await request(app)
    .get('/api/v1/users/nutrition-config')
    .expect(200, { data: { bmrFormula: 'MIFFLIN_ST_JEOR' } });
  await request(alternative)
    .get('/api/v1/users/nutrition-config')
    .expect(200, { data: { bmrFormula: 'HARRIS_BENEDICT' } });
  await request(app)
    .get('/api/v1/users/nutrition-config')
    .set('Content-Type', 'application/json')
    .send('{')
    .expect(400);
});
afterAll(async () => {
  await db.outboxEvent.deleteMany({ where: { aggregateId: { in: [userId, otherId, adminId] } } });
  await db.user.deleteMany({ where: { id: { in: [userId, otherId, adminId] } } });
  await db.$disconnect();
  await isolation.end();
});
it('creates a profile with frozen targets and documented defaults', async () => {
  const response = await send('post', '/users/me/profile').send(profile);
  expect(response.status).toBe(201);
  expect(response.body.data.version).toBe(1);
  expect(response.body.data.mealsPerDay).toBe(5);
  expect(response.body.data.weeklyBudgetPln).toBe(70000);
  expect(response.body.data.targetCalories).toBeGreaterThan(2000);
  await send('post', '/users/me/profile').send(profile).expect(409);
  await send('get', '/users/me/profile', otherId).expect(404);
});
it('recalculates weight changes and serializes versions and outbox sequence', async () => {
  await send('post', '/users/me/profile').send(profile).expect(201);
  const initial = await send('get', '/users/me/profile');
  await Promise.all([
    send('patch', '/users/me/profile').send({ weightKg: 85 }).expect(200),
    send('patch', '/users/me/profile').send({ weeklyBudgetPln: 80000 }).expect(200),
  ]);
  const response = await send('get', '/users/me/profile');
  expect(response.body.data.weightKg).toBe(85);
  expect(response.body.data.weeklyBudgetPln).toBe(80000);
  expect(response.body.data.version).toBe(3);
  expect(response.body.data.targetCalories).toBeGreaterThan(initial.body.data.targetCalories);
  const events = await db.outboxEvent.findMany({
    where: { aggregateId: userId },
    orderBy: { sequence: 'asc' },
  });
  expect(events.map((event) => event.sequence)).toEqual([2, 3, 4]);
});
it('validates adult range, real dates, meals and budget', async () => {
  for (const change of [
    { weightKg: 29 },
    { heightCm: 251 },
    { birthDate: '2020-01-01' },
    { birthDate: '1990-02-30' },
    { mealsPerDay: 3 },
    { weeklyBudgetPln: -1 },
  ]) {
    const response = await send('patch', '/users/me/profile').send(change);
    expect(response.status).toBe(400);
    expect(response.body.error.details.length).toBeGreaterThan(0);
  }
});
it('replaces restrictions with shared allergen validation and versioning', async () => {
  await send('post', '/users/me/profile').send(profile).expect(201);
  await send('put', '/users/me/restrictions')
    .send({
      restrictions: [
        { type: 'ALLERGEN', value: 'MILK' },
        { type: 'DIET_TYPE', value: 'LACTOSE_FREE' },
        { type: 'DISLIKED_INGREDIENT', value: 'Brokuły' },
      ],
    })
    .expect(200);
  await send('put', '/users/me/restrictions')
    .send({ restrictions: [{ type: 'ALLERGEN', value: 'UNKNOWN' }] })
    .expect(400);
  await request(app).get(`/internal/users/${userId}/nutrition-profile`).expect(403);
  const response = await request(app)
    .get(`/internal/users/${userId}/nutrition-profile`)
    .set('X-Service-Token', config.serviceToken);
  expect(response.body.data.restrictions).toHaveLength(3);
  expect(response.body.data.profileVersion).toBe(2);
  await send('put', '/users/me/restrictions').send({ restrictions: [] }).expect(200);
  expect(await db.userRestriction.count({ where: { userId } })).toBe(0);
});
it('keeps exactly one default with concurrent address creation and rejects forged verification', async () => {
  const body = {
    street: 'Testowa 1',
    city: 'Warszawa',
    postalCode: '00-001',
  };
  await send('post', '/users/me/addresses')
    .send({ ...body, verificationStatus: 'VERIFIED' })
    .expect(400);
  const responses = await Promise.all([
    send('post', '/users/me/addresses').send(body),
    send('post', '/users/me/addresses').send(body),
  ]);
  expect(responses.every((response) => response.status === 201)).toBe(true);
  const addresses = await db.address.findMany({ where: { userId } });
  expect(addresses.filter((address) => address.isDefault)).toHaveLength(1);
  expect(
    addresses.every((address) => address.verificationStatus === 'PENDING' && !address.latitude),
  ).toBe(true);
  const second = addresses.find((address) => !address.isDefault)!;
  const selected = await request(app)
    .get(`/internal/users/${userId}/address?addressId=${second.id}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(200);
  expect(selected.body.data.id).toBe(second.id);
  expect(selected.body.data.isDefault).toBe(false);
  await request(app)
    .get(`/internal/users/${otherId}/address?addressId=${second.id}`)
    .set('X-Service-Token', config.serviceToken)
    .expect(404);
  await request(app)
    .get(`/internal/users/${userId}/address?addressId=invalid`)
    .set('X-Service-Token', config.serviceToken)
    .expect(400);
  await send('patch', `/users/me/addresses/${second.id}`).send({ isDefault: true }).expect(200);
  await send('patch', `/users/me/addresses/${second.id}`, otherId)
    .send({ street: 'Cudza' })
    .expect(404);
  await send('delete', `/users/me/addresses/${second.id}`, otherId).expect(404);
  for (const [actor, role] of [
    [otherId, 'COURIER'],
    [adminId, 'ADMIN'],
  ] as const) {
    await send('patch', `/users/me/addresses/${second.id}`, actor, role)
      .send({ street: 'Forbidden change' })
      .expect(404);
    await send('delete', `/users/me/addresses/${second.id}`, actor, role).expect(404);
  }
  expect((await db.address.findUniqueOrThrow({ where: { id: second.id } })).street).not.toBe(
    'Forbidden change',
  );

  await send('delete', `/users/me/addresses/${second.id}`).expect(204);
  expect(await db.address.count({ where: { userId, isDefault: true } })).toBe(1);
  const internal = await request(app)
    .get(`/internal/users/${userId}/address`)
    .set('X-Service-Token', config.serviceToken);
  expect(internal.status).toBe(200);
  await send('post', '/users/me/addresses')
    .send({ ...body, postalCode: '001' })
    .expect(400);
});
it('protects the admin endpoints and never lists secrets', async () => {
  await send('get', '/admin/users').expect(403);
  for (const role of ['CLIENT', 'COURIER'] as const) {
    await send('get', '/admin/users', userId, role).expect(403);
    await send('patch', `/admin/users/${otherId}`, userId, role)
      .send({ isActive: false })
      .expect(403);
  }
  expect((await db.user.findUniqueOrThrow({ where: { id: otherId } })).isActive).toBe(true);

  const response = await send(
    'get',
    '/admin/users?role=CLIENT&isActive=true&limit=1',
    adminId,
    'ADMIN',
  );
  expect(response.status).toBe(200);
  expect(response.body.data).toHaveLength(1);
  expect(response.body.data[0].passwordHash).toBeUndefined();
  expect(response.body.meta.total).toBeGreaterThan(0);
  await send('patch', `/admin/users/${otherId}`, adminId, 'ADMIN')
    .send({ isActive: false })
    .expect(200);
  await send('get', '/users/me/profile', otherId).expect(401);
});

it('lists only the authenticated owner addresses and rejects an anonymous listing', async () => {
  const created = await send('post', '/users/me/addresses')
    .send({ street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' })
    .expect(201);
  const own = await send('get', '/users/me/addresses').expect(200);
  expect(own.body.data.map((address: { id: string }) => address.id)).toEqual([
    created.body.data.id,
  ]);
  const other = await send('get', '/users/me/addresses', otherId).expect(200);
  expect(other.body.data).toEqual([]);
  await request(app).get('/api/v1/users/me/addresses').expect(401);
});
