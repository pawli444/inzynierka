import { Pool } from 'pg';

export function testDatabase(
  raw = process.env.TEST_DATABASE_URL ??
    'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid test database URL');
  }
  if (
    process.env.NODE_ENV !== 'test' ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !/^\/[a-z0-9_]+_test$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Database reset requires NODE_ENV=test and a local *_test database without options',
    );
  return new Pool({ connectionString: url.toString() });
}
const identifier = (value: string) => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(value)) throw new Error('Invalid test SQL identifier');
  return '"' + value + '"';
};
/** Only named schemas in a verified, local test database may be reset. */
export async function resetDatabase(db: Pool, schema = 'public') {
  identifier(schema);
  // Validate the actual pool destination, not only the caller's environment.
  if (!db.options.connectionString) throw new Error('An explicit test connection URL is required');
  const probe = testDatabase(db.options.connectionString);
  await probe.end();
  const connection = await db.connect();
  try {
    const current = (await connection.query('SELECT current_database() AS name')).rows[0]
      .name as string;
    if (!/^[a-z0-9_]+_test$/.test(current))
      throw new Error('Refusing to reset a non-test database');
    const rows = (
      await connection.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename <> '_prisma_migrations' AND tablename NOT LIKE '%Migration' ORDER BY tablename",
        [schema],
      )
    ).rows;
    if (rows.length) {
      const outside = await connection.query(
        `SELECT 1 FROM pg_constraint c
        JOIN pg_class parent ON parent.oid=c.confrelid JOIN pg_namespace pn ON pn.oid=parent.relnamespace
        JOIN pg_class child ON child.oid=c.conrelid JOIN pg_namespace cn ON cn.oid=child.relnamespace
        WHERE c.contype='f' AND pn.nspname=$1 AND cn.nspname<>$1 LIMIT 1`,
        [schema],
      );
      if (outside.rowCount)
        throw new Error('Refusing a reset that would cascade outside the test schema');
      await connection.query(
        `TRUNCATE ${rows.map(({ tablename }) => identifier(schema) + '.' + identifier(tablename)).join(',')} RESTART IDENTITY CASCADE`,
      );
    }
  } finally {
    connection.release();
  }
}
