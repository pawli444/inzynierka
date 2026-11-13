import 'dotenv/config';
import { Pool } from 'pg';
import { pathToFileURL } from 'node:url';
export async function auditPasswordCosts(connection: Pick<Pool, 'query'>) {
  // Aggregate inside PostgreSQL: hashes, emails and account identifiers never leave the DB.
  const result = await connection.query<{ cost: number | null; count: string }>(`
    SELECT CASE WHEN "passwordHash" ~ '^\\$2[aby]\\$[0-9]{2}\\$[./A-Za-z0-9]{53}$'
      THEN substring("passwordHash" FROM 5 FOR 2)::int ELSE NULL END AS cost,
      COUNT(*)::text AS count FROM "User" GROUP BY cost ORDER BY cost NULLS LAST
  `);
  const counts: Record<string, number> = {};
  let total = 0,
    invalid = 0,
    belowMinimum = 0;
  for (const row of result.rows) {
    const count = Number(row.count);
    total += count;
    if (row.cost === null || row.cost < 4 || row.cost > 31) invalid += count;
    else {
      counts[String(row.cost)] = count;
      if (row.cost < 12) belowMinimum += count;
    }
  }
  return {
    total,
    invalid,
    belowMinimum,
    minimumCost: 12,
    counts,
    status: !total ? 'EMPTY' : invalid || belowMinimum ? 'FAIL' : 'PASS',
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const url = process.env.USERS_AUDIT_DATABASE_URL;
  if (!url)
    throw new Error(
      'Set USERS_AUDIT_DATABASE_URL to the intended users database. Credentials must not be passed as CLI arguments.',
    );
  let schema: string;
  try {
    const parsed = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error();
    schema = parsed.searchParams.get('schema') ?? 'public';
  } catch {
    throw new Error('Invalid users audit database URL');
  }
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error('Invalid audit schema');
  const db = new Pool({
    connectionString: url,
    options: `-c search_path=${schema}`,
    connectionTimeoutMillis: 5000,
  });
  try {
    const connection = await db.connect();
    try {
      await connection.query('BEGIN READ ONLY');
      const report = await auditPasswordCosts(connection);
      await connection.query('COMMIT');
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'PASS' ? 0 : report.status === 'EMPTY' ? 2 : 1;
    } finally {
      connection.release();
    }
  } catch {
    console.error('Password cost audit failed. Check database access and read-only permissions.');
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
