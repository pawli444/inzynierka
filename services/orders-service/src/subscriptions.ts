import { ConflictError, NotFoundError } from '@nutriplan/common';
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
