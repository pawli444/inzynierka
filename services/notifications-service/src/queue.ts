import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { createLogger, decryptResetToken } from '@nutriplan/common';
import type { MailTransport, MailMessage } from './mail.ts';
const logger = createLogger({ service: 'notifications-service' });
const releaseScript =
  'if redis.call("GET",KEYS[1]) == ARGV[1] then return redis.call("DEL",KEYS[1]) else return 0 end';

export async function dispatchQueuedNotifications(
  db: Pool,
  transport: MailTransport,
  serviceToken: string,
  redis: Redis,
  { limit = 20, now = new Date() }: { limit?: number; now?: Date } = {},
) {
  for (let i = 0; i < limit; i++) {
    const client = await db.connect();
    let lockKey: string | undefined;
    const lockToken = randomUUID();
    try {
      await client.query('BEGIN');
      const row = (
        await client.query(
          `SELECT * FROM "Notification"
        WHERE "encryptedMessage" IS NOT NULL AND (
          "status"='QUEUED' OR ("status"='FAILED' AND "attempts"<3 AND "nextAttemptAt"<=$1)
          OR ("status"='SENDING' AND "updatedAt"<=$1 - INTERVAL '1 minute'))
        ORDER BY "createdAt","id" FOR UPDATE SKIP LOCKED LIMIT 1`,
          [now],
        )
      ).rows[0];
      if (!row) {
        await client.query('COMMIT');
        return;
      }
      const candidateKey = `notification:send:${row.id}`;
      if ((await redis.set(candidateKey, lockToken, 'PX', 45000, 'NX')) !== 'OK') {
        await client.query('ROLLBACK');
        return;
      }
      lockKey = candidateKey;
      let status = 'SKIPPED',
        providerId = null,
        failureCode = null;
      let attempts = row.attempts as number,
        nextAttemptAt: Date | null = null;
      if (row.expiresAt && row.expiresAt <= now) failureCode = 'MESSAGE_EXPIRED';
      else if (attempts >= 3) {
        status = 'DEAD_LETTER';
        failureCode = 'ATTEMPTS_EXHAUSTED';
      } else {
        attempts++;
        await client.query(
          'UPDATE "Notification" SET "status"=\'SENDING\',"attempts"=$2,"updatedAt"=$3 WHERE "id"=$1',
          [row.id, attempts, now],
        );
        try {
          const message: MailMessage = JSON.parse(
            decryptResetToken(row.encryptedMessage, `notification-body:${serviceToken}`),
          );
          const result = await transport.send(message);
          status = result?.skipped ? 'SKIPPED' : 'SENT';
          providerId = result?.providerId ?? null;
        } catch {
          status = attempts >= 3 ? 'DEAD_LETTER' : 'FAILED';
          failureCode = 'TRANSPORT_FAILURE';
          if (status === 'FAILED')
            nextAttemptAt = new Date(now.getTime() + (attempts === 1 ? 60000 : 300000));
        }
      }
      await client.query(
        `UPDATE "Notification" SET "status"=$2,"providerId"=$3,"failureCode"=$4,
        "attempts"=$5,"nextAttemptAt"=$6,"updatedAt"=$7,"transport"=$8,
        "encryptedMessage"=CASE WHEN $2 IN ('FAILED','DEAD_LETTER') THEN "encryptedMessage" ELSE NULL END WHERE "id"=$1`,
        [
          row.id,
          status,
          providerId,
          failureCode,
          attempts,
          nextAttemptAt,
          now,
          transport.mode ?? row.transport,
        ],
      );
      await client.query('COMMIT');
      if (status === 'DEAD_LETTER')
        logger.error(
          { notificationId: row.id, attempts },
          'Email delivery exhausted; manual retry required',
        );
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
      if (lockKey) {
        try {
          await redis.eval(releaseScript, 1, lockKey, lockToken);
        } catch {
          logger.warn('Notification lock release failed; TTL will release it');
        }
      }
    }
  }
}
