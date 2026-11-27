import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createLogger, encryptResetToken, decryptResetToken } from '@nutriplan/common';
import {
  eventEnvelopeSchema,
  subscriptionRenewalReminderPayloadSchema,
} from '@nutriplan/contracts';
import { renderTemplate, type TemplateName } from './templates.ts';
import type { MailTransport } from './mail.ts';
import type { StoredMailMessage } from './notifications.ts';
import { findRecipient, loadInternal, type RecipientSource } from './recipients.ts';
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
  'payment.refunded': { template: 'REFUND_PROCESSED', producer: 'payments-service' },
  'order.cancelled': { template: 'ORDER_CANCELLED', producer: 'orders-service' },
  'subscription.renewal.reminder': {
    template: 'SUBSCRIPTION_RENEWAL_REMINDER',
    producer: 'orders-service',
  },
  'delivery.scheduled': { template: 'DELIVERY_TOMORROW', producer: 'delivery-service' },
  'delivery.reminder': { template: 'DELIVERY_REMINDER', producer: 'delivery-service' },
  'delivery.completed': { template: 'DELIVERY_COMPLETED', producer: 'delivery-service' },
  'mealplan.generated': { template: 'MEAL_PLAN_READY', producer: 'recommendations-service' },
};
export const notificationEventTypes = Object.keys(mapping);
export interface EventJobConfig extends RecipientSource {
  frontendUrl: string;
  ordersUrl: string;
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
  let skipRecipient = false;
  const renewal =
    event.type === 'subscription.renewal.reminder'
      ? subscriptionRenewalReminderPayloadSchema.parse(payload)
      : null;
  if (renewal) {
    const snapshot = await loadInternal(
      config,
      config.ordersUrl,
      `/internal/subscriptions/${renewal.subscriptionId}`,
    );
    skipRecipient =
      !snapshot ||
      snapshot.status !== 'ACTIVE' ||
      snapshot.id !== renewal.subscriptionId ||
      snapshot.userId !== renewal.userId ||
      snapshot.nextRenewalAt !== renewal.renewsAt ||
      snapshot.nextWeekStart !== `${renewal.weekStart}T00:00:00.000Z`;
  }
  if (event.type.startsWith('delivery.')) {
    const orderId = z.uuid().parse(payload.orderId);
    const order = await loadInternal(config, config.ordersUrl, `/internal/orders/${orderId}`);
    if (!order || order.id !== orderId) throw new Error('Delivery order unavailable');
    userId = order.userId;
    skipRecipient =
      event.type === 'delivery.reminder' &&
      (order.status === 'CANCELLED' || order.status === 'REFUNDED');
  }
  const recipientId = z.uuid().parse(userId);
  const recipient = skipRecipient ? null : await findRecipient(config, recipientId);
  let message: StoredMailMessage | undefined;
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
    if (event.type === 'payment.succeeded' || event.type === 'payment.refunded') {
      data.amount = payload.amount;
      data.currency = payload.currency;
    }
    if (event.type.startsWith('delivery.')) {
      const date = z.iso.date().parse(payload.scheduledDate ?? payload.deliveryDate);
      data.deliveryDate = date;
      if (event.type === 'delivery.reminder') expiresAt = new Date(`${date}T00:00:00Z`);
    }
    if (event.type === 'mealplan.generated') data.mealPlanId = payload.mealPlanId;
    if (renewal) {
      expiresAt = new Date(renewal.renewsAt);
      data.renewalDate = new Intl.DateTimeFormat('pl-PL', {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: 'Europe/Warsaw',
      }).format(expiresAt);
      data.weekStart = renewal.weekStart;
    }
    message = {
      to: recipient.email,
      ...renderTemplate(target.template, data),
      template: target.template,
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

export { dispatchQueuedNotifications } from './queue.ts';
