import type { Pool } from 'pg';
import { z } from 'zod';
import { OrsClient } from './ors-client.ts';
const addressSchema = z.object({
  street: z.string().min(1),
  city: z.string().min(1),
  postalCode: z.string().regex(/^\d{2}-\d{3}$/),
});
export async function geocodePending(db: Pool, client: OrsClient, limit = 10, now = new Date()) {
  if (client.config.mock) return;
  for (let index = 0; index < limit; index++) {
    const connection = await db.connect();
    try {
      await connection.query('BEGIN');
      const row = (
        await connection.query(
          'SELECT id,address FROM "Delivery" WHERE "status"=\'SCHEDULED\' AND "geocodingStatus"=\'PENDING\' AND ("geocodingNextAttemptAt" IS NULL OR "geocodingNextAttemptAt"<=$1) ORDER BY "createdAt",id FOR UPDATE SKIP LOCKED LIMIT 1',
          [now],
        )
      ).rows[0];
      if (!row) {
        await connection.query('COMMIT');
        return;
      }
      let point: [number, number] | null = null,
        temporary = false;
      try {
        const address = addressSchema.parse(row.address);
        point = await client.geocode(address);
      } catch (error) {
        temporary = !(error instanceof z.ZodError);
      }
      await connection.query(
        'UPDATE "Delivery" SET "longitude"=$2,"latitude"=$3,"geocodingStatus"=$4,"geocodingNextAttemptAt"=$5,"geocodingFailureCode"=$6 WHERE id=$1',
        [
          row.id,
          point?.[0] ?? null,
          point?.[1] ?? null,
          point ? 'VERIFIED' : temporary ? 'PENDING' : 'FAILED',
          temporary ? new Date(now.getTime() + 300000) : null,
          point ? null : temporary ? 'PROVIDER_UNAVAILABLE' : 'ADDRESS_REQUIRES_REVIEW',
        ],
      );
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }
}
