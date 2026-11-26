import { ConflictError, NotFoundError } from '@nutriplan/common';
import {
  eventEnvelopeSchema,
  subscriptionRenewalReminderPayloadSchema,
} from '@nutriplan/contracts';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from './generated/prisma/client.ts';

const publicSubscription = {
  id: true,
  initialOrderId: true,
  frequency: true,
  status: true,
  maxTotalPln: true,
  nextWeekStart: true,
  nextRenewalAt: true,
  pausedAt: true,
  cancelledAt: true,
} as const;

export async function changeSubscriptionStatus(
  db: PrismaClient,
  id: string,
  userId: string,
  action: 'pause' | 'cancel',
) {
  return db.$transaction(async (tx) => {
    // Renewal acquisition must use this same row lock before creating an order.
    const [owned] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Subscription" WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE
    `;
    if (!owned) throw new NotFoundError('Nie znaleziono subskrypcji');
    const subscription = await tx.subscription.findUniqueOrThrow({
      where: { id },
      select: publicSubscription,
    });
    const next = action === 'cancel' ? 'CANCELLED' : 'PAUSED';
    if (subscription.status === next) return subscription;
    if (subscription.status === 'CANCELLED')
      throw new ConflictError('Subskrypcja została już anulowana');
    const now = new Date();
    return tx.subscription.update({
      where: { id },
      data:
        action === 'cancel'
          ? { status: 'CANCELLED', cancelledAt: now }
          : { status: 'PAUSED', pausedAt: now },
      select: publicSubscription,
    });
  });
}

export async function queueSubscriptionReminders(db: PrismaClient, now = new Date()) {
  const latest = new Date(now.getTime() + 48 * 3_600_000);
  return db.$transaction(async (tx) => {
    const due = await tx.$queryRaw<
      { id: string; userId: string; nextWeekStart: Date; nextRenewalAt: Date }[]
    >`
      SELECT "id", "userId", "nextWeekStart", "nextRenewalAt" FROM "Subscription"
      WHERE "status" = 'ACTIVE'
        AND "renewalReminderQueuedAt" IS NULL
        AND "nextRenewalAt" > ${now} AND "nextRenewalAt" <= ${latest}
      ORDER BY "nextRenewalAt", "id" LIMIT 20 FOR UPDATE SKIP LOCKED
    `;
    for (const subscription of due) {
      const eventId = randomUUID();
      const payload = subscriptionRenewalReminderPayloadSchema.parse({
        subscriptionId: subscription.id,
        userId: subscription.userId,
        renewsAt: subscription.nextRenewalAt.toISOString(),
        weekStart: subscription.nextWeekStart.toISOString().slice(0, 10),
      });
      const envelope = eventEnvelopeSchema.parse({
        eventId,
        type: 'subscription.renewal.reminder',
        version: 1,
        occurredAt: now.toISOString(),
        correlationId: eventId,
        producer: 'orders-service',
        payload,
      });
      await tx.outboxEvent.create({
        data: {
          id: eventId,
          aggregateId: eventId,
          sequence: 1,
          type: envelope.type,
          payload: { ...envelope, payload },
        },
      });
      await tx.subscription.update({
        where: { id: subscription.id },
        data: { renewalReminderQueuedAt: now },
      });
    }
    return due.length;
  });
}
