import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { encryptResetToken } from '@nutriplan/common';
import { renderTemplate } from './templates.ts';
import { findRecipient, type RecipientSource } from './recipients.ts';
import type { MailTransport } from './mail.ts';

export const preferencesBody = z.object({ marketingUpdates: z.boolean() }).strict();
export const unsubscribeBody = z
  .object({
    token: z
      .string()
      .length(117)
      .regex(/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/),
  })
  .strict();

export async function marketingPreference(db: Pick<Pool, 'query'>, userId: string, lock = false) {
  const result = await db.query<{ enabled: boolean; revision: string }>(
    `SELECT "enabled","revision" FROM "NotificationPreference" WHERE "userId"=$1 AND "type"='MARKETING_UPDATE'${lock ? ' FOR SHARE' : ''}`,
    [userId],
  );
  return result.rows[0];
}

export async function setMarketingPreference(db: Pool, userId: string, enabled: boolean) {
  await db.query(
    `INSERT INTO "NotificationPreference" ("userId","type","enabled","revision")
     VALUES ($1,'MARKETING_UPDATE',$2,$3)
     ON CONFLICT ("userId","type") DO UPDATE SET "enabled"=EXCLUDED."enabled","revision"=EXCLUDED."revision"
     WHERE "NotificationPreference"."enabled" IS DISTINCT FROM EXCLUDED."enabled"`,
    [userId, enabled, randomUUID()],
  );
}

export function preferencesSummary(marketingUpdates: boolean) {
  return { marketingUpdates, payment: true, delivery: true };
}

function signature(secret: string, userId: string, revision: string) {
  return createHmac('sha256', secret)
    .update(`notification-unsubscribe:v1:${userId}:${revision}`)
    .digest('base64url');
}

export async function unsubscribe(db: Pool, secret: string, token: string) {
  const [userId, revision, supplied] = token.split('.');
  if (!z.uuid().safeParse(userId).success || !z.uuid().safeParse(revision).success) return false;
  if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(signature(secret, userId, revision))))
    return false;
  const result = await db.query(
    `UPDATE "NotificationPreference" SET "enabled"=false,"revision"=$3
     WHERE "userId"=$1 AND "type"='MARKETING_UPDATE' AND "revision"=$2 AND "enabled"`,
    [userId, revision, randomUUID()],
  );
  return result.rowCount === 1;
}

export async function enqueueMarketingUpdate(
  db: Pool,
  transport: MailTransport,
  config: RecipientSource & { frontendUrl: string },
  userId: string,
) {
  const preference = await marketingPreference(db, userId);
  if (!preference?.enabled) return { status: 'SKIPPED' };
  const recipient = await findRecipient(config, userId);
  if (!recipient) return { status: 'SKIPPED' };
  const id = randomUUID();
  const link = new URL('/notification-preferences/unsubscribe', config.frontendUrl);
  const token = `${userId}.${preference.revision}.${signature(config.serviceToken, userId, preference.revision)}`;
  link.hash = new URLSearchParams({ token }).toString();
  const message = {
    to: recipient.email,
    ...renderTemplate('MARKETING_UPDATE', {
      firstName: recipient.firstName,
      unsubscribeUrl: link.toString(),
    }),
    messageId: `<${id}@nutriplan.local>`,
  };
  await db.query(
    `INSERT INTO "Notification" ("id","recipient","subject","transport","status","encryptedMessage","marketingUserId","consentRevision")
     VALUES ($1,$2,$3,$4,'QUEUED',$5,$6,$7)`,
    [
      id,
      message.to,
      message.subject,
      transport.mode ?? 'mailhog',
      encryptResetToken(JSON.stringify(message), `notification-body:${config.serviceToken}`),
      userId,
      preference.revision,
    ],
  );
  return { id, status: 'QUEUED' };
}
