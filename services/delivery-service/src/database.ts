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
    for (const file of [
      '001_deliveries',
      '002_geocoding',
      '003_nearest_neighbor',
      '004_courier_api',
      '005_delivery_reminders',
      '006_couriers',
      '007_delivery_rescheduling',
      '008_window_timezone',
    ]) {
      const version = file.slice(0, 3);
      if (
        (await client.query('SELECT 1 FROM "DeliveryMigration" WHERE "version"=$1', [version]))
          .rowCount
      )
        continue;
      await client.query(
        await readFile(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'),
      );
      await client.query('INSERT INTO "DeliveryMigration" ("version") VALUES ($1)', [version]);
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
