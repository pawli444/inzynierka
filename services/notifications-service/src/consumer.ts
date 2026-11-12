import type Redis from 'ioredis';
import type { Pool } from 'pg';
import { decryptResetToken, consumeStoredEvent, createSqlAdapter } from '@nutriplan/common';
import { eventEnvelopeSchema, userRegisteredPayloadSchema } from '@nutriplan/contracts';
import type { MailTransport } from './mail.ts';
import { sendNotification } from './notifications.ts';
import { renderTemplate, type TemplateName } from './templates.ts';
const adapters = new WeakMap<Pool, ReturnType<typeof createSqlAdapter>>();
export const streams = [
  'user.password.reset.requested',
  'user.password.changed',
  'user.account.locked',
].map((type) => `events:${type}`);
export async function deliverEvent(
  raw: string,
  db: Pool,
  transport: MailTransport,
  serviceToken: string,
  frontendUrl: string,
): Promise<void> {
  const event = eventEnvelopeSchema.parse(JSON.parse(raw));
  const { email, encryptedToken } = event.payload;
  if (typeof email !== 'string') throw new Error('Missing recipient');
  userRegisteredPayloadSchema.shape.email.parse(email);
  const connection = await db.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [event.eventId]);
    if (
      (await connection.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.eventId]))
        .rowCount
    ) {
      await connection.query('COMMIT');
      return;
    }
    let template: TemplateName;
    const data: Record<string, unknown> = {};
    if (event.type === 'user.password.reset.requested') {
      if (typeof encryptedToken !== 'string') throw new Error('Missing encrypted reset token');
      const token = decryptResetToken(encryptedToken, serviceToken);
      const url = new URL('/reset-password', frontendUrl);
      url.hash = new URLSearchParams({ token }).toString();
      template = 'PASSWORD_RESET';
      data.actionUrl = url.toString();
    } else if (event.type === 'user.password.changed') {
      template = 'PASSWORD_CHANGED';
    } else if (event.type === 'user.account.locked') {
      template = 'ACCOUNT_LOCKED';
    } else throw new Error('Unsupported email event');
    const receipt = await sendNotification(db, transport, {
      to: email,
      ...renderTemplate(template, data),
      messageId: `<${event.eventId}@nutriplan.local>`,
    });
    if (receipt.status === 'FAILED') throw new Error('Email transport failed');
    await connection.query('INSERT INTO "ProcessedEvent" ("eventId") VALUES ($1)', [event.eventId]);
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
export async function processStreamEntry(
  redis: Redis,
  db: Pool,
  transport: MailTransport,
  stream: string,
  id: string,
  fields: string[],
  serviceToken: string,
  frontendUrl: string,
) {
  let adapter = adapters.get(db);
  if (!adapter) {
    adapter = createSqlAdapter((text, values) => db.query(text, values));
    adapters.set(db, adapter);
  }
  await consumeStoredEvent({
    db: adapter,
    redis,
    stream,
    group: 'notifications-email',
    streamId: id,
    fields,
    handler: (raw) => deliverEvent(raw, db, transport, serviceToken, frontendUrl),
  });
}
