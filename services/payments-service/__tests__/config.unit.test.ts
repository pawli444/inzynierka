import { loadPaymentsConfig } from '../src/config.ts';

const env = {
  DATABASE_URL: 'postgresql://unused/payments',
  REDIS_URL: 'redis://unused',
  JWT_SECRET: 'jwt-test-secret-'.repeat(3),
  SERVICE_TOKEN: 'service-test-secret-'.repeat(3),
  STRIPE_SECRET_KEY: 'sk_test_fixture',
  STRIPE_SUCCESS_URL: 'http://localhost:5173/orders/success',
  STRIPE_CANCEL_URL: 'http://localhost:5173/orders/cancel',
};

it('accepts only test keys, including in production deployments', () => {
  expect(loadPaymentsConfig({ ...env, NODE_ENV: 'production' }).port).toBe(3005);
  for (const key of [
    'sk_live_forbidden',
    'pk_test_notasecret',
    '',
    'sk_test_fixture\nAuthorization:bad',
  ])
    expect(() => loadPaymentsConfig({ ...env, STRIPE_SECRET_KEY: key })).toThrow();
});

it('fails before startup on missing infrastructure, unsafe callbacks, or an unsupported mock', () => {
  for (const key of [
    'DATABASE_URL',
    'REDIS_URL',
    'JWT_SECRET',
    'SERVICE_TOKEN',
    'STRIPE_SUCCESS_URL',
    'STRIPE_CANCEL_URL',
  ])
    expect(() => loadPaymentsConfig({ ...env, [key]: '' })).toThrow();
  for (const value of [
    'javascript:alert(1)',
    'https://user:password@example.com',
    'http://localhost:5173/#bad',
  ])
    expect(() => loadPaymentsConfig({ ...env, STRIPE_SUCCESS_URL: value })).toThrow();
  expect(() => loadPaymentsConfig({ ...env, STRIPE_MOCK: 'true' })).toThrow('I-069');
});
