import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { appendDeliveryEvent } from './events.ts';

export async function enqueueDeliveryReminders(db: Pool, now = new Date()) {
  if (now.getUTCHours() < 8) return 0;
  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows } = await tx.query<{ id: string }>(
      `SELECT d.id FROM "Delivery" d JOIN "DeliveryOrder" o ON o."orderId"=d."orderId"
       WHERE d."scheduledDate"=$1 AND d.status IN ('SCHEDULED','ASSIGNED')
         AND d."reminderQueuedAt" IS NULL AND o.status='CONFIRMED'
       ORDER BY d.id LIMIT 100 FOR UPDATE OF d SKIP LOCKED`,
      [tomorrow],
    );
    for (const { id } of rows) {
      await appendDeliveryEvent(tx, id, 'delivery.reminder', {}, randomUUID(), now);
      await tx.query('UPDATE "Delivery" SET "reminderQueuedAt"=$2 WHERE id=$1', [id, now]);
    }
    await tx.query('COMMIT');
    return rows.length;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}
