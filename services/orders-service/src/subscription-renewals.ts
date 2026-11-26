import { ServiceUnavailableError } from '@nutriplan/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createOrder } from './checkout.ts';
import type { OrdersConfig } from './config.ts';
import type { PrismaClient } from './generated/prisma/client.ts';
import { nextSubscriptionWeek, renewalIntervalMs, renewalLeadTimeMs } from './subscriptions.ts';

const retryDelayMs = 60_000;
const batchSize = 5;

async function claimRenewal(db: PrismaClient, now: Date) {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Subscription"
      WHERE status = 'ACTIVE' AND "nextRenewalAt" <= ${now}
        AND ("nextRenewalAttemptAt" IS NULL OR "nextRenewalAttemptAt" <= ${now})
      ORDER BY "nextRenewalAt", id LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    const [row] = rows;
    if (!row) return { kind: 'empty' } as const;
    const subscription = await tx.subscription.findUniqueOrThrow({
      where: { id: row.id },
      include: { initialOrder: { select: { addressSnapshot: true } } },
    });
    const latestOrderAt = subscription.nextWeekStart.getTime() - renewalLeadTimeMs;
    const reminded = subscription.renewalReminderQueuedAt;
    const noticeEnds = reminded ? reminded.getTime() + renewalLeadTimeMs : null;
    if (now.getTime() >= latestOrderAt || noticeEnds === null || noticeEnds >= latestOrderAt) {
      const weeks = Math.floor(Math.max(0, now.getTime() - latestOrderAt) / renewalIntervalMs) + 1;
      await tx.subscription.update({
        where: { id: row.id },
        data: nextSubscriptionWeek(subscription, weeks),
      });
      return { kind: 'deferred' } as const;
    }
    await tx.subscription.update({
      where: { id: row.id },
      data: { nextRenewalAttemptAt: new Date(Math.max(now.getTime() + retryDelayMs, noticeEnds)) },
    });
    return noticeEnds <= now.getTime()
      ? ({ kind: 'claimed', subscription } as const)
      : ({ kind: 'deferred' } as const);
  });
}

const renewalReceipt = z.object({
  data: z.object({ id: z.uuid(), status: z.literal('ACCEPTED'), totalCostPln: z.int().positive() }),
});
const renewalAddress = z.object({ id: z.uuid() });

export async function processSubscriptionRenewals(
  db: PrismaClient,
  config: OrdersConfig,
  fetchImpl = fetch,
  onRetry: (subscriptionId: string) => void = () => undefined,
) {
  for (let index = 0; index < batchSize; index += 1) {
    const checkoutStartedAt = new Date();
    const claim = await claimRenewal(db, checkoutStartedAt);
    if (claim.kind === 'empty') return;
    if (claim.kind === 'deferred') continue;
    const { subscription } = claim;
    const renewal = { subscriptionId: subscription.id, renewalId: subscription.nextRenewalId };
    try {
      const address = renewalAddress.parse(subscription.initialOrder.addressSnapshot);
      const response = await fetchImpl(
        new URL('/internal/meal-plans/renewal', config.recommendationsUrl),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Service-Token': config.serviceToken,
            'X-Correlation-Id': renewal.renewalId,
          },
          body: JSON.stringify({
            userId: subscription.userId,
            renewalId: renewal.renewalId,
            weekStart: subscription.nextWeekStart.toISOString().slice(0, 10),
            maxTotalPln: subscription.maxTotalPln,
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!response.ok) throw new ServiceUnavailableError('Nie można przygotować planu odnowienia');
      const plan = renewalReceipt.parse(await response.json()).data;
      if (plan.totalCostPln > subscription.maxTotalPln)
        throw new Error('Plan exceeds the renewal ceiling');
      await createOrder({
        db,
        config,
        userId: subscription.userId,
        key: `renewal:${renewal.renewalId}`,
        body: { mealPlanId: plan.id, addressId: address.id },
        correlationId: renewal.renewalId,
        checkoutStartedAt,
        fetchImpl,
        renewal,
      });
    } catch {
      onRetry(subscription.id);
    }
  }
}

const paymentReceipt = z.object({
  data: z.object({
    status: z.enum(['CREATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED']),
  }),
});

export async function processRenewalCharges(
  db: PrismaClient,
  config: OrdersConfig,
  fetchImpl = fetch,
  onRetry: (orderId: string) => void = () => undefined,
) {
  if (!config.subscriptionBillingEnabled) return;
  const now = new Date();
  const jobs = await db.order.findMany({
    where: {
      status: 'PENDING_PAYMENT',
      cancellation: null,
      nextRenewalPaymentAt: { lte: now },
      startDate: { gt: now },
    },
    orderBy: [{ nextRenewalPaymentAt: 'asc' }, { id: 'asc' }],
    take: batchSize,
    select: { id: true, nextRenewalPaymentAt: true, renewalSubscriptionId: true },
  });
  await Promise.all(
    jobs.map(async (job) => {
      if (!job.renewalSubscriptionId) return;
      const leased = await db.order.updateMany({
        where: { id: job.id, nextRenewalPaymentAt: job.nextRenewalPaymentAt },
        data: { nextRenewalPaymentAt: new Date(now.getTime() + retryDelayMs) },
      });
      if (!leased.count) return;
      try {
        const response = await fetchImpl(
          new URL(
            `/internal/payments/${job.id}/renewal`,
            config.paymentsUrl ?? 'http://localhost:3005',
          ),
          {
            method: 'POST',
            headers: { 'X-Service-Token': config.serviceToken, 'X-Correlation-Id': randomUUID() },
            signal: AbortSignal.timeout(19_000),
          },
        );
        if (!response.ok)
          throw new ServiceUnavailableError('Płatność odnowienia oczekuje na uzgodnienie');
        const { status } = paymentReceipt.parse(await response.json()).data;
        if (status === 'CREATED' || status === 'PROCESSING') return;
        await db.$transaction(async (tx) => {
          await tx.order.update({ where: { id: job.id }, data: { nextRenewalPaymentAt: null } });
          if (status === 'FAILED')
            await tx.subscription.updateMany({
              where: { id: job.renewalSubscriptionId!, status: 'ACTIVE' },
              data: { status: 'PAUSED', pausedAt: new Date() },
            });
        });
      } catch {
        onRetry(job.id);
      }
    }),
  );
}
