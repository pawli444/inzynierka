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

it('fails before startup on missing infrastructure or unsafe callbacks', () => {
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
});

it('allows keyless mock sessions only in test and development', () => {
  const mockEnv = { ...env, STRIPE_SECRET_KEY: '', STRIPE_MOCK: 'true' };
  for (const NODE_ENV of ['development', 'test'])
    expect(loadPaymentsConfig({ ...mockEnv, NODE_ENV })).toMatchObject({
      stripeMock: true,
      stripeSecretKey: '',
    });
  for (const NODE_ENV of ['production', 'staging'])
    expect(() => loadPaymentsConfig({ ...mockEnv, NODE_ENV })).toThrow(
      'STRIPE_MOCK is available only in test or development',
    );
});
