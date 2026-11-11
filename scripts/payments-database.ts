export function paymentsDatabaseUrl(env: NodeJS.ProcessEnv = process.env, test = false): string {
  const explicit = test ? env.TEST_PAYMENTS_DATABASE_URL : env.PAYMENTS_DATABASE_URL;
  if (explicit) return explicit;
  const url = new URL(
    test && env.TEST_DATABASE_URL ? env.TEST_DATABASE_URL : 'postgresql://nutriplan@127.0.0.1',
  );
  if (!(test && env.TEST_DATABASE_URL)) {
    url.port = test ? (env.TEST_POSTGRES_PORT ?? '5433') : (env.POSTGRES_PORT ?? '5432');
    url.pathname = test ? '/nutriplan_test' : '/payments';
    const password = test
      ? (env.TEST_POSTGRES_PASSWORD ?? 'test-only-password')
      : env.POSTGRES_PASSWORD;
    if (!password) throw new Error('POSTGRES_PASSWORD or PAYMENTS_DATABASE_URL is required');
    url.password = password;
  }
  if (test) url.searchParams.set('schema', 'payments');
  return url.toString();
}
