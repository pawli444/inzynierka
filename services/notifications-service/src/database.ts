import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

// Keep the existing pg service; apply each version once, atomically across replicas.
export async function migrateNotifications(db: Pool): Promise<void> {
  const sql = await readFile(
    new URL('../migrations/001_notifications.sql', import.meta.url),
    'utf8',
  );
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('notifications:migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS "NotificationMigration" ("version" TEXT PRIMARY KEY, "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    );
    const applied = await client.query('SELECT 1 FROM "NotificationMigration" WHERE "version"=$1', [
      '001',
    ]);
    if (!applied.rowCount) {
      await client.query(sql);
      await client.query('INSERT INTO "NotificationMigration" ("version") VALUES ($1)', ['001']);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
