export function benchmarkDatabaseUrl(env: NodeJS.ProcessEnv = process.env, test = false): string {
  const explicit = test ? env.TEST_RECOMMENDATIONS_DATABASE_URL : env.BENCHMARK_DATABASE_URL;
  if (explicit) return explicit;
  if (test && env.TEST_DATABASE_URL) {
    const shared = new URL(env.TEST_DATABASE_URL);
    shared.searchParams.set('schema', 'recommendations');
    return shared.toString();
  }
  const url = new URL('postgresql://nutriplan@127.0.0.1');
  url.port = test ? (env.TEST_POSTGRES_PORT ?? '5433') : (env.POSTGRES_PORT ?? '5432');
  url.pathname = test ? '/nutriplan_test' : '/recommendations';
  if (test) url.searchParams.set('schema', 'recommendations');
  const password = test
    ? (env.TEST_POSTGRES_PASSWORD ?? 'test-only-password')
    : env.POSTGRES_PASSWORD;
  if (!password)
    throw new Error(
      'POSTGRES_PASSWORD or BENCHMARK_DATABASE_URL is required; use --storage csv for an explicit offline pilot',
    );
  url.password = password;
  return url.toString();
}
