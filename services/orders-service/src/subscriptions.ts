import { ConflictError, NotFoundError, paginationMeta } from '@nutriplan/common';
import {
  eventEnvelopeSchema,
  subscriptionRenewalReminderPayloadSchema,
} from '@nutriplan/contracts';
import { randomUUID } from 'node:crypto';
import type { Order, Prisma, PrismaClient, Subscription } from './generated/prisma/client.ts';

export const renewalLeadTimeMs = 48 * 3_600_000;
export const renewalIntervalMs = 7 * 86_400_000;

export function nextSubscriptionWeek(subscription: Subscription, weeks = 1) {
  return {
    nextWeekStart: new Date(subscription.nextWeekStart.getTime() + weeks * renewalIntervalMs),
    nextRenewalAt: new Date(subscription.nextRenewalAt.getTime() + weeks * renewalIntervalMs),
    nextRenewalId: randomUUID(),
    nextRenewalAttemptAt: null,
    renewalReminderQueuedAt: null,
  };
}

export interface RenewalOrderContext {
  subscriptionId: string;
  renewalId: string;
}

export async function activateWeeklySubscription(
  tx: Prisma.TransactionClient,
  order: Order,
  paymentId: string,
  mandate: { termsVersion: 'weekly-v1'; maxTotalPln: number },
  now: Date,
) {
  if (order.startDate.getUTCDay() !== 1 || order.renewalSubscriptionId) return;
  let nextWeek = order.startDate.getTime() + renewalIntervalMs;
  const renewalOffset = 72 * 3_600_000;
  if (nextWeek <= now.getTime() + renewalOffset + renewalLeadTimeMs) {
    const delay = now.getTime() + renewalOffset + renewalLeadTimeMs - nextWeek;
    nextWeek += (Math.floor(delay / renewalIntervalMs) + 1) * renewalIntervalMs;
  }
  await tx.subscription.upsert({
    where: { initialOrderId: order.id },
    update: {},
    create: {
      userId: order.userId,
      initialOrderId: order.id,
      paymentMandateId: paymentId,
      consentVersion: mandate.termsVersion,
      maxTotalPln: mandate.maxTotalPln,
      nextWeekStart: new Date(nextWeek),
      nextRenewalAt: new Date(nextWeek - renewalOffset),
    },
  });
}

export async function lockRenewalForOrder(
  tx: Prisma.TransactionClient,
  renewal: RenewalOrderContext,
  order: { userId: string; startDate: Date; amount: number },
) {
  await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${renewal.subscriptionId} FOR UPDATE`;
  const subscription = await tx.subscription.findUnique({ where: { id: renewal.subscriptionId } });
  const now = Date.now();
  if (
    !subscription ||
    subscription.status !== 'ACTIVE' ||
    subscription.userId !== order.userId ||
    subscription.nextRenewalId !== renewal.renewalId ||
    subscription.nextRenewalAt.getTime() > now ||
    subscription.nextWeekStart.getTime() !== order.startDate.getTime() ||
    !subscription.renewalReminderQueuedAt ||
    subscription.renewalReminderQueuedAt.getTime() + renewalLeadTimeMs > now ||
    order.startDate.getTime() < now + renewalLeadTimeMs ||
    order.amount > subscription.maxTotalPln
  )
    throw new ConflictError('Odnowienie nie jest już dostępne');
  return subscription;
}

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

export async function listSubscriptions(
  db: PrismaClient,
  userId: string,
  page: number,
  limit: number,
) {
  const where = { userId };
  const [data, total] = await db.$transaction(
    [
      db.subscription.findMany({
        where,
        select: publicSubscription,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      db.subscription.count({ where }),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
  return { data, meta: paginationMeta({ page, limit, total }) };
}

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
  const latest = new Date(now.getTime() + renewalLeadTimeMs);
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
