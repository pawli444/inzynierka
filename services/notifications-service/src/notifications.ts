import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { encryptResetToken } from '@nutriplan/common';
import type { MailMessage, MailTransport } from './mail.ts';
import type { TemplateName } from './templates.ts';
import type { DeliveryPolicy } from './delivery-policy.ts';

export type StoredMailMessage = MailMessage & { template?: TemplateName };

export const notificationBody = z
  .object({
    to: z.email().max(254),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n]+$/),
    text: z.string().min(1).max(50000),
    html: z.string().min(1).max(50000).optional(),
  })
  .strict();

export interface NotificationReceipt {
  id: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  providerId: string | null;
}

export async function sendNotification(
  db: Pool,
  transport: MailTransport,
  message: MailMessage,
  serviceToken: string,
  { deliveryPolicy, template }: { deliveryPolicy?: DeliveryPolicy; template?: TemplateName } = {},
): Promise<NotificationReceipt> {
  // Only allow one bare email address. Never accept SMTP recipient lists/headers.
  notificationBody.parse({
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
  const id = randomUUID();
  const outgoing = { ...message, messageId: message.messageId ?? `<${id}@nutriplan.local>` };
  await db.query(
    'INSERT INTO "Notification" ("id","recipient","subject","transport","status","encryptedMessage") VALUES ($1,$2,$3,$4,\'SENDING\',$5)',
    [
      id,
      message.to,
      message.subject,
      transport.mode ?? 'mailhog',
      encryptResetToken(
        JSON.stringify({ ...outgoing, template }),
        `notification-body:${serviceToken}`,
      ),
    ],
  );
  const skip = await deliveryPolicy?.reserve(message, { id, mode: transport.mode, template });
  let receipt: NotificationReceipt = { id, status: 'SKIPPED', providerId: null };
  if (!skip) {
    await db.query('UPDATE "Notification" SET "attempts"=1 WHERE "id"=$1', [id]);
    try {
      const result = await transport.send(outgoing);
      receipt = {
        id,
        status: result?.skipped ? 'SKIPPED' : 'SENT',
        providerId: result?.providerId ?? null,
      };
    } catch {
      receipt = { id, status: 'FAILED', providerId: null };
    }
  }
  await db.query(
    'UPDATE "Notification" SET "status"=$2, "providerId"=$3, "failureCode"=$4, "nextAttemptAt"=CASE WHEN $2=\'FAILED\' THEN CURRENT_TIMESTAMP + INTERVAL \'1 minute\' ELSE NULL END, "encryptedMessage"=CASE WHEN $2=\'FAILED\' THEN "encryptedMessage" ELSE NULL END, "updatedAt"=CURRENT_TIMESTAMP WHERE "id"=$1',
    [
      id,
      receipt.status,
      receipt.providerId,
      skip ?? (receipt.status === 'FAILED' ? 'TRANSPORT_FAILURE' : null),
    ],
  );
  return receipt;
}
