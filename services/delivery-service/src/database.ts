import type { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { consumerFailureSchemaSql } from '@nutriplan/common';
export async function migrateDelivery(db: Pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('delivery:migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS "DeliveryMigration" ("version" TEXT PRIMARY KEY,"appliedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    );
    if (
      !(await client.query('SELECT 1 FROM "DeliveryMigration" WHERE "version"=\'001\'')).rowCount
    ) {
      await client.query(
        await readFile(new URL('../migrations/001_deliveries.sql', import.meta.url), 'utf8'),
      );
      await client.query('INSERT INTO "DeliveryMigration" ("version") VALUES (\'001\')');
    }
    await client.query(consumerFailureSchemaSql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
