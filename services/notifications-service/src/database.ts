import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

// Keep the existing pg service; apply each version once, atomically across replicas.
export async function migrateNotifications(db: Pool): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('notifications:migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS "NotificationMigration" ("version" TEXT PRIMARY KEY, "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    );
    for (const file of ['001_notifications', '002_event_jobs', '003_retries', '004_preferences']) {
      const version = file.slice(0, 3);
      const applied = await client.query(
        'SELECT 1 FROM "NotificationMigration" WHERE "version"=$1',
        [version],
      );
      if (applied.rowCount) continue;
      await client.query(
        await readFile(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'),
      );
      await client.query('INSERT INTO "NotificationMigration" ("version") VALUES ($1)', [version]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
