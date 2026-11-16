import { Pool } from 'pg';
import { createSecurityFixture } from '../../../../scripts/security/fixture.ts';
import { verifySecurityFixture } from '../../../../scripts/security/verify-fixture.ts';

it('boots all seven isolated services, verifies three roles, and removes its database schemas', async () => {
  const fixture = await createSecurityFixture();
  try {
    const probes = await verifySecurityFixture(fixture);
    expect(probes).toHaveLength(33);
    expect(probes.filter((probe) => probe.status === 200)).toHaveLength(29);
    expect(probes.find((probe) => probe.role === 'anonymous')?.status).toBe(401);
    expect(probes.filter((probe) => probe.status === 403)).toHaveLength(2);
  } finally {
    await fixture.close();
  }
  const db = new Pool({
    connectionString:
      process.env.TEST_DATABASE_URL ??
      'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test',
  });
  try {
    const result = await db.query(
      'SELECT nspname FROM pg_namespace WHERE nspname = ANY($1::text[])',
      [fixture.databaseSchemas],
    );
    expect(result.rows).toEqual([]);
  } finally {
    await db.end();
  }
}, 30000);
