import { Pool } from 'pg';
import { createSecurityFixture } from '../../../../scripts/security/fixture.ts';
import { verifySecurityFixture } from '../../../../scripts/security/verify-fixture.ts';

it('boots all seven isolated services, verifies three roles, and removes its database schemas', async () => {
  const fixture = await createSecurityFixture();
  try {
    const probes = await verifySecurityFixture(fixture);
    expect(probes).toHaveLength(33);
    const webhook = await fetch(fixture.gateway + '/api/v1/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 'not-a-signature' },
      body: '{}',
    });
    expect(webhook.status).toBe(400);
    expect((await webhook.json()).error.code).toBe('VALIDATION_ERROR');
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

it('raises only the explicitly requested fixture budget while retaining Redis counters', async () => {
  const fixture = await createSecurityFixture({ scanRequestBudget: 200 });
  try {
    for (let index = 0; index < 101; index++) {
      const response = await fetch(fixture.gateway + '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${fixture.tokens.client}` },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('RateLimit-Limit')).toBe('200');
      expect(Number(response.headers.get('RateLimit-Remaining'))).toBe(198 - index);
      await response.arrayBuffer();
    }
  } finally {
    await fixture.close();
  }
}, 30000);
