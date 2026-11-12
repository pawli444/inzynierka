import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createLogger, encryptResetToken, decryptResetToken } from '@nutriplan/common';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { renderTemplate, type TemplateName } from './templates.ts';
import type { MailTransport, MailMessage } from './mail.ts';
const logger = createLogger({ service: 'notifications-service' });
const mapping: Record<string, { template: TemplateName; producer: string }> = {
  'user.registered': { template: 'WELCOME', producer: 'users-service' },
  'user.password.reset.requested': { template: 'PASSWORD_RESET', producer: 'users-service' },
  'user.password.changed': { template: 'PASSWORD_CHANGED', producer: 'users-service' },
  'user.account.locked': { template: 'ACCOUNT_LOCKED', producer: 'users-service' },
  'order.created': { template: 'ORDER_CONFIRMATION', producer: 'orders-service' },
  'payment.succeeded': { template: 'PAYMENT_SUCCESS', producer: 'payments-service' },
  'payment.failed': { template: 'PAYMENT_FAILED', producer: 'payments-service' },
  'payment.expired': { template: 'PAYMENT_EXPIRED', producer: 'payments-service' },
  'order.cancelled': { template: 'ORDER_CANCELLED', producer: 'orders-service' },
  'delivery.scheduled': { template: 'DELIVERY_TOMORROW', producer: 'delivery-service' },
  'delivery.completed': { template: 'DELIVERY_COMPLETED', producer: 'delivery-service' },
  'mealplan.generated': { template: 'MEAL_PLAN_READY', producer: 'recommendations-service' },
};
export const notificationEventTypes = Object.keys(mapping);
export interface EventJobConfig {
  serviceToken: string;
  frontendUrl: string;
  usersUrl: string;
  ordersUrl: string;
  fetchImpl?: typeof fetch;
}
async function internal(config: EventJobConfig, origin: string, path: string) {
  const response = await (config.fetchImpl ?? fetch)(new URL(path, origin), {
    headers: { 'X-Service-Token': config.serviceToken },
    signal: AbortSignal.timeout(4000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Recipient dependency unavailable');
  return (await response.json()).data;
}

export async function enqueueDomainEvent(
  raw: string,
  db: Pool,
  transport: MailTransport,
  config: EventJobConfig,
): Promise<void> {
  const event = eventEnvelopeSchema.extend({ type: z.string() }).parse(JSON.parse(raw));
  const target = Object.hasOwn(mapping, event.type) ? mapping[event.type] : undefined;
  if (!target) {
    logger.warn({ eventId: event.eventId }, 'Unknown notification event ignored');
    return;
  }
  if (event.version !== 1 || event.producer !== target.producer)
    throw new Error('Invalid notification provenance');
  if (
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.eventId])).rowCount
  )
    return;
  const payload = event.payload;
  let userId = payload.userId;
  if (event.type.startsWith('delivery.')) {
    const orderId = z.uuid().parse(payload.orderId);
    const order = await internal(config, config.ordersUrl, `/internal/orders/${orderId}`);
    if (!order || order.id !== orderId) throw new Error('Delivery order unavailable');
    userId = order.userId;
  }
  const recipientId = z.uuid().parse(userId);
  const contact = await internal(config, config.usersUrl, `/internal/users/${recipientId}/contact`);
  const recipient =
    contact === null
      ? null
      : z
          .object({ id: z.uuid(), email: z.email(), firstName: z.string().min(1).max(200) })
          .parse(contact);
  if (recipient && recipient.id !== recipientId) throw new Error('Recipient identity mismatch');
  let message: MailMessage | undefined;
  let expiresAt: Date | null = null;
  if (!recipient)
    logger.warn(
      { eventId: event.eventId, userId: recipientId },
      'Notification recipient unavailable; skipped',
    );
  else {
    const data: Record<string, unknown> = { firstName: recipient.firstName };
    if (event.type === 'user.password.reset.requested') {
      const encrypted = z.string().parse(payload.encryptedToken);
      const url = new URL('/reset-password', config.frontendUrl);
      url.hash = new URLSearchParams({
        token: decryptResetToken(encrypted, config.serviceToken),
      }).toString();
      data.actionUrl = url.toString();
      expiresAt = new Date(Date.parse(event.occurredAt) + 30 * 60000);
    }
    if (
      event.type.startsWith('order.') ||
      event.type.startsWith('payment.') ||
      event.type.startsWith('delivery.')
    )
      data.orderId = z.uuid().parse(payload.orderId);
    if (event.type === 'payment.succeeded') {
      data.amount = payload.amount;
      data.currency = payload.currency;
    }
    if (event.type.startsWith('delivery.')) data.deliveryDate = payload.deliveryDate;
    if (event.type === 'mealplan.generated') data.mealPlanId = payload.mealPlanId;
    message = {
      to: recipient.email,
      ...renderTemplate(target.template, data),
      messageId: `<${event.eventId}@nutriplan.local>`,
    };
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [event.eventId]);
    if (
      !(await client.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.eventId]))
        .rowCount
    ) {
      if (message)
        await client.query(
          'INSERT INTO "Notification" ("id","recipient","subject","transport","status","sourceEventId","encryptedMessage","expiresAt") VALUES ($1,$2,$3,$4,\'QUEUED\',$5,$6,$7)',
          [
            randomUUID(),
            message.to,
            message.subject,
            transport.mode ?? 'mailhog',
            event.eventId,
            encryptResetToken(JSON.stringify(message), `notification-body:${config.serviceToken}`),
            expiresAt,
          ],
        );
      await client.query('INSERT INTO "ProcessedEvent" ("eventId") VALUES ($1)', [event.eventId]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Initial durable dispatcher. Retry scheduling and Redis coordination are I-078.
export async function dispatchQueuedNotifications(
  db: Pool,
  transport: MailTransport,
  serviceToken: string,
  limit = 20,
) {
  for (let i = 0; i < limit; i++) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const row = (
        await client.query(
          'SELECT * FROM "Notification" WHERE "status"=\'QUEUED\' ORDER BY "createdAt", "id" FOR UPDATE SKIP LOCKED LIMIT 1',
        )
      ).rows[0];
      if (!row) {
        await client.query('COMMIT');
        return;
      }
      let status = 'SKIPPED',
        providerId = null,
        failureCode = null;
      if (row.expiresAt && row.expiresAt <= new Date()) failureCode = 'MESSAGE_EXPIRED';
      else {
        try {
          const message: MailMessage = JSON.parse(
            decryptResetToken(row.encryptedMessage, `notification-body:${serviceToken}`),
          );
          const result = await transport.send(message);
          status = result?.skipped ? 'SKIPPED' : 'SENT';
          providerId = result?.providerId ?? null;
        } catch {
          status = 'FAILED';
          failureCode = 'TRANSPORT_FAILURE';
        }
      }
      await client.query(
        'UPDATE "Notification" SET "status"=$2,"providerId"=$3,"failureCode"=$4,"encryptedMessage"=CASE WHEN $2=\'FAILED\' THEN "encryptedMessage" ELSE NULL END,"updatedAt"=CURRENT_TIMESTAMP WHERE "id"=$1',
        [row.id, status, providerId, failureCode],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
