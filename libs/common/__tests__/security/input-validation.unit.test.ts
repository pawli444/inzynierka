import request from 'supertest';
import { Router, type Express } from 'express';
import { jest } from '@jest/globals';
import { issueAccessToken } from '../../src/security/access-token.ts';
import { createUsersApp } from '../../../../services/users-service/src/app.ts';
import { createAuthRouter } from '../../../../services/users-service/src/auth/routes.ts';
import { createPasswordRouter } from '../../../../services/users-service/src/auth/passwords.ts';
import { createProfileRouter } from '../../../../services/users-service/src/nutrition/routes.ts';
import { createMenuApp } from '../../../../services/menu-service/src/app.ts';
import { createMenuRouter } from '../../../../services/menu-service/src/menu/routes.ts';
import { createOrdersApp } from '../../../../services/orders-service/src/app.ts';
import { createPaymentsApp } from '../../../../services/payments-service/src/app.ts';
import { createRecommendationsApp } from '../../../../services/recommendations-service/src/app.ts';
import { createNotificationsApp } from '../../../../services/notifications-service/src/app.ts';
import { createDeliveryApp } from '../../../../services/delivery-service/src/app.ts';

const id = '00000000-0000-4000-8000-000000000001';
const secret = 'input-validation-jwt-at-least-thirty-two-characters';
const config = {
  port: 3000,
  nodeEnv: 'test',
  serviceName: 'input-test',
  logLevel: 'silent',
  databaseUrl: 'unused',
  redisUrl: 'unused',
  jwtSecret: secret,
  serviceToken: secret,
  allowedOrigins: [],
  jsonBodyLimit: '100kb',
  snapshotTtlSeconds: 300,
  bcryptRounds: 12,
  refreshTokenDays: 7,
  usersUrl: 'http://users.test',
  ordersUrl: 'http://orders.test',
  menuUrl: 'http://menu.test',
  recommendationsUrl: 'http://recommendations.test',
  stripeSecretKey: 'unused',
  successUrl: 'https://example.test/success',
  cancelUrl: 'https://example.test/cancel',
};
const forbidden = jest.fn(() => {
  throw new Error('Business dependency reached by invalid input');
});
const db = new Proxy(
  {},
  {
    get: (_target, field) =>
      field === 'user'
        ? { findUnique: async () => ({ id, isActive: true }) }
        : new Proxy(forbidden, { get: () => forbidden }),
  },
) as never;
const redis = { eval: async () => [1, 1000] } as never;
const logger = { info() {}, error() {}, warn() {} };
const meal = {
  slug: 'audit-meal',
  name: 'Audit meal',
  description: 'A valid meal for input validation',
  category: 'LUNCH',
  pricePln: 1500,
  weightG: 250,
  calories: 200,
  proteinG: 25,
  carbsG: 25,
  fatG: 0,
  ingredients: [{ code: 'milk', amountG: 250 }],
  dietTags: [],
  allergenCodes: [],
};
const csv =
  'name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,ingredients\nAudit meal,A valid meal description,LUNCH,1500,250,200,25,25,0,milk:250\n';
const profile = {
  sex: 'MALE',
  birthDate: '1995-06-15',
  heightCm: 180,
  weightKg: 80,
  activityLevel: 'MODERATE',
  goal: 'MAINTENANCE',
};
const address = { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' };
let apps: Record<string, Express>;
beforeAll(async () => {
  const users = Router();
  users.use(await createAuthRouter(db, config, logger));
  users.use(createPasswordRouter(db, config));
  users.use(createProfileRouter(db, config, logger));
  apps = {
    users: createUsersApp({ config, logger, authRouter: users }),
    menu: createMenuApp({
      config,
      logger,
      menuRouter: createMenuRouter({ db, redis, config, logger }),
    }),
    orders: createOrdersApp({ config, db }),
    payments: createPaymentsApp({ config, db, redis, stripe: {} as never, logger }),
    recommendations: createRecommendationsApp({ config, db, redis }),
    notifications: createNotificationsApp({
      db,
      transport: {} as never,
      serviceToken: secret,
      jwtSecret: secret,
      pingRedis: async () => 'PONG',
    }),
    delivery: createDeliveryApp({
      db,
      jwtSecret: secret,
      pingRedis: async () => 'PONG',
      apiDependencies: {
        ors: {} as never,
        serviceToken: secret,
        usersUrl: 'http://users.test',
        ordersUrl: 'http://orders.test',
        depot: [21, 52],
        fetchImpl: async () => {
          forbidden();
          throw new Error();
        },
      },
    }),
  };
});
beforeEach(() => forbidden.mockClear());
function send(service: string, method: string, path: string, body: unknown, role = 'ADMIN') {
  const access = issueAccessToken({ id, role }, secret);
  return request(apps[service])
    [method as 'post'](path)
    .auth(access, { type: 'bearer' })
    .set('X-Service-Token', secret)
    .set('Idempotency-Key', id)
    .send(body as object)
    .timeout({ response: 1500, deadline: 2000 });
}
const actions: [string, string, string, object, string?][] = [
  ['users', 'delete', `/api/v1/users/me/addresses/${id}`, {}],
  ['menu', 'delete', `/api/v1/admin/meals/${id}`, {}],
  ['recommendations', 'delete', `/api/v1/meal-plans/${id}`, {}],
  [
    'users',
    'post',
    '/api/v1/auth/register',
    {
      email: 'audit@example.test',
      password: 'AuditPassword123!',
      firstName: 'Jan',
      lastName: 'Test',
    },
  ],
  [
    'users',
    'post',
    '/api/v1/auth/login',
    { email: 'audit@example.test', password: 'AuditPassword123!' },
  ],
  ['users', 'post', '/api/v1/auth/refresh', {}],
  ['users', 'post', '/api/v1/auth/logout', {}],
  ['users', 'post', '/api/v1/auth/password-reset/request', { email: 'audit@example.test' }],
  [
    'users',
    'post',
    '/api/v1/auth/password-reset/confirm',
    { token: 'a'.repeat(64), password: 'AuditPassword123!' },
  ],
  [
    'users',
    'patch',
    '/api/v1/users/me/password',
    { oldPassword: 'AuditPassword123!', password: 'DifferentPassword123!' },
  ],
  ['users', 'post', '/api/v1/users/me/profile', profile],
  ['users', 'patch', '/api/v1/users/me/profile', profile],
  [
    'users',
    'put',
    '/api/v1/users/me/restrictions',
    { restrictions: [{ type: 'ALLERGEN', value: 'MILK' }] },
  ],
  ['users', 'post', '/api/v1/users/me/addresses', address],
  ['users', 'patch', `/api/v1/users/me/addresses/${id}`, address],
  ['users', 'patch', `/api/v1/admin/users/${id}`, { isActive: false }],
  ['menu', 'post', '/api/v1/admin/meals', meal],
  ['menu', 'patch', `/api/v1/admin/meals/${id}`, { name: 'Changed meal' }],
  ['menu', 'patch', `/api/v1/admin/meals/${id}/availability`, { isAvailable: false }],
  ['menu', 'patch', '/api/v1/admin/meals/availability', { ids: [id], isAvailable: false }],
  ['menu', 'post', '/api/v1/admin/meals/import', { csv }],
  ['menu', 'post', '/api/v1/admin/meals/import/preview', { csv }],
  ['orders', 'post', '/api/v1/orders', { mealPlanId: id, addressId: id }],
  [
    'orders',
    'patch',
    `/api/v1/admin/orders/${id}/status`,
    { status: 'IN_PREPARATION', expectedStatus: 'CONFIRMED', reason: 'Audit' },
  ],
  ['payments', 'post', '/api/v1/payments/checkout', { orderId: id }],
  ['recommendations', 'post', '/api/v1/ai/conversations', { externalProcessingAccepted: true }],
  [
    'recommendations',
    'post',
    `/api/v1/ai/conversations/${id}/messages`,
    { content: 'Dlaczego tyle białka?' },
  ],
  ['recommendations', 'post', '/api/v1/meal-plans/generate', { weekStart: '2099-01-15' }],
  ['recommendations', 'patch', `/api/v1/meal-plans/${id}/accept`, {}],
  ['recommendations', 'post', `/internal/meal-plans/${id}/validate-order`, { userId: id }],
  [
    'notifications',
    'post',
    '/internal/notifications',
    { to: 'audit@example.test', subject: 'Test', text: 'Test message' },
  ],
  ['notifications', 'post', `/api/v1/admin/notifications/${id}/retry`, {}],
  [
    'delivery',
    'patch',
    '/api/v1/delivery/preferences',
    { timeWindowFrom: '06:00', timeWindowTo: '10:00' },
  ],
  ['delivery', 'post', '/api/v1/admin/routes/generate', { date: '2099-01-15', courierId: id }],
  ['delivery', 'post', `/api/v1/routes/${id}/start`, {}, 'COURIER'],
  ['delivery', 'patch', `/api/v1/routes/${id}/stops/${id}/complete`, {}, 'COURIER'],
];
it.each(
  actions.map(([service, method, path, body, role]) => [
    service,
    method,
    path,
    body,
    role ?? 'ADMIN',
  ]),
)(
  '%s %s %s rejects an unknown top-level field before business effects',
  async (service, method, path, body, role) => {
    await send(
      service,
      method,
      path,
      { ...body, unexpectedField: 'must-not-be-ignored' },
      role,
    ).expect(400);
    expect(forbidden).not.toHaveBeenCalled();
  },
);
it.each([
  ['users', 'post', '/api/v1/auth/login', { email: { $ne: null }, password: { $gt: '' } }],
  ['users', 'post', '/api/v1/users/me/profile', { ...profile, heightCm: -1 }],
  ['users', 'post', '/api/v1/users/me/profile', { ...profile, weightKg: 1e100 }],
  [
    'users',
    'put',
    '/api/v1/users/me/restrictions',
    { restrictions: [{ type: 'ALLERGEN', value: 'MILK', userId: id }] },
  ],
  [
    'menu',
    'post',
    '/api/v1/admin/meals',
    { ...meal, ingredients: [{ code: 'milk', amountG: 250, admin: true }] },
  ],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, pricePln: -1 }],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, calories: 1e100 }],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, name: 'x'.repeat(10000) }],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, imageUrl: 'not-a-url' }],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, imageUrl: 'javascript:alert(1)' }],
  ['menu', 'post', '/api/v1/admin/meals', { ...meal, sourceUrl: 'file:///etc/passwd' }],
  [
    'menu',
    'patch',
    '/api/v1/admin/meals/availability',
    { ids: ["' OR 1=1--"], isAvailable: false },
  ],
  ['orders', 'post', '/api/v1/orders', { mealPlanId: '../../etc/passwd', addressId: id }],
  ['payments', 'post', '/api/v1/payments/checkout', { orderId: { $ne: null } }],
  [
    'notifications',
    'post',
    '/internal/notifications',
    { to: 'audit@example.test', template: 'PASSWORD_RESET', data: { actionUrl: 'not-a-url' } },
  ],
  [
    'notifications',
    'post',
    '/internal/notifications',
    { to: 'audit@example.test', subject: 'x\r\nBcc: other@example.test', text: 'Test' },
  ],
] as [string, string, string, object][])(
  '%s %s %s handles hostile field types/ranges without 500',
  async (service, method, path, body) => {
    await send(service, method, path, body).expect(400);
    expect(forbidden).not.toHaveBeenCalled();
  },
);
it.each(
  Object.keys({ users: 1, menu: 1, orders: 1, payments: 1, recommendations: 1, delivery: 1 }),
)('%s rejects NUL and deep JSON before business dispatch', async (service) => {
  await send(service, 'post', '/unused', { text: 'bad\0text' }).expect(400);
  let value: unknown = 'leaf';
  for (let i = 0; i < 40; i++) value = { nested: value };
  await send(service, 'post', '/unused', value).expect(400);
  const raw = '{"number":1e999}';
  await request(apps[service])
    .post('/unused')
    .set('Content-Type', 'application/json')
    .send(raw)
    .expect(400);
  expect(forbidden).not.toHaveBeenCalled();
});
it('does not mutate Object.prototype from a JSON prototype payload', async () => {
  await request(apps.users)
    .post('/api/v1/auth/login')
    .set('Content-Type', 'application/json')
    .send(
      '{"email":"audit@example.test","password":"AuditPassword123!","__proto__":{"admin":true}}',
    )
    .expect(400);
  expect(Object.prototype).not.toHaveProperty('admin');
  expect(forbidden).not.toHaveBeenCalled();
});
it.each(['text/html', 'application/octet-stream', 'multipart/form-data'])(
  'rejects unsupported CSV transport %s',
  async (type) => {
    await request(apps.menu)
      .post('/api/v1/admin/meals/import')
      .auth(issueAccessToken({ id, role: 'ADMIN' }, secret), { type: 'bearer' })
      .set('Content-Type', type)
      .send(csv)
      .expect(400);
    expect(forbidden).not.toHaveBeenCalled();
  },
);

it('rejects nested NUL and over-deep notification variables before invoking the mail transport', async () => {
  await send('notifications', 'post', '/internal/notifications', {
    to: 'audit@example.test',
    template: 'WELCOME',
    data: { firstName: 'nul\0name' },
  }).expect(400);
  let value: unknown = 'leaf';
  for (let i = 0; i < 40; i++) value = { nested: value };
  await send('notifications', 'post', '/internal/notifications', {
    to: 'audit@example.test',
    template: 'WELCOME',
    data: { firstName: value },
  }).expect(400);
  expect(forbidden).not.toHaveBeenCalled();
});

it.each(['users', 'menu', 'orders', 'payments', 'recommendations', 'delivery'])(
  '%s rejects NUL in query or route parameters without database errors',
  async (service) => {
    await request(apps[service]).get('/unused?q=%00').expect(400);
    await request(apps[service]).get('/unused/%00').expect(400);
    expect(forbidden).not.toHaveBeenCalled();
  },
);

it('rejects invalid UTF-8 uploads and unpaired Unicode surrogates without interpreting them', async () => {
  const access = issueAccessToken({ id, role: 'ADMIN' }, secret);
  await request(apps.menu)
    .post('/api/v1/admin/meals/import')
    .auth(access, { type: 'bearer' })
    .set('Content-Type', 'text/csv')
    .send(Buffer.from([0xff, 0xfe, 0xff]))
    .expect(400);
  await send('users', 'post', '/api/v1/auth/register', {
    email: 'audit@example.test',
    password: 'AuditPassword123!',
    firstName: '\ud800',
    lastName: 'Test',
  }).expect(400);
  expect(forbidden).not.toHaveBeenCalled();
});
