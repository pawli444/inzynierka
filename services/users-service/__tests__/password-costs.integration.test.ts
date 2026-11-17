import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import bcrypt from 'bcrypt';
import { auditPasswordCosts } from '../../../scripts/audit-password-costs.ts';
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const schema = `password_audit_${randomUUID().replaceAll('-', '')}`;
const admin = new Pool({ connectionString: databaseUrl });
const db = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await db.query('CREATE TABLE "User" ("passwordHash" TEXT NOT NULL)');
});
afterAll(async () => {
  await db.end();
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
});
beforeEach(async () => {
  await db.query('TRUNCATE "User"');
});
it('reports aggregate bcrypt costs without returning hashes and flags weak or invalid records', async () => {
  const good = await bcrypt.hash('SyntheticAudit123!', 12),
    weak = await bcrypt.hash('SyntheticAudit123!', 10);
  await db.query('INSERT INTO "User" ("passwordHash") VALUES ($1),($2),($3)', [
    good,
    weak,
    'invalid-hash',
  ]);
  const connection = await db.connect();
  try {
    await connection.query('BEGIN READ ONLY');
    const report = await auditPasswordCosts(connection);
    await connection.query('COMMIT');
    expect(report).toEqual({
      total: 3,
      invalid: 1,
      belowMinimum: 1,
      minimumCost: 12,
      counts: { '10': 1, '12': 1 },
      status: 'FAIL',
    });
    expect(JSON.stringify(report)).not.toContain(good);
    expect(JSON.stringify(report)).not.toContain(weak);
  } finally {
    connection.release();
  }
  expect((await db.query('SELECT COUNT(*)::int AS total FROM "User"')).rows[0].total).toBe(3);
});
it('does not certify an empty database as passing the production audit', async () => {
  await db.query('TRUNCATE "User"');
  expect(await auditPasswordCosts(db)).toMatchObject({ total: 0, status: 'EMPTY' });
});
