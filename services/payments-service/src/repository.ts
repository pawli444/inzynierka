import { NotFoundError, paginationMeta } from '@nutriplan/common';
import type { PrismaClient, PaymentStatus } from './generated/prisma/client.ts';

// Never serialize Payment wholesale: it contains the immutable Stripe request.
const paymentSelect = {
  id: true,
  orderId: true,
  status: true,
  amountPln: true,
  currency: true,
  requiresReview: true,
  sessionExpiresAt: true,
  createdAt: true,
  updatedAt: true,
  cardLast4: true,
  cardBrand: true,
} as const;
type Summary = { cardLast4: string | null; cardBrand: string | null };
function publicSummary<T extends Summary>(payment: T) {
  const { cardLast4, cardBrand, ...data } = payment;
  return { ...data, card: cardLast4 && cardBrand ? { last4: cardLast4, brand: cardBrand } : null };
}

export async function paymentByOrder(db: PrismaClient, orderId: string) {
  const payment = await db.payment.findUnique({
    where: { orderId },
    select: {
      ...paymentSelect,
      userId: true,
      stripeSessionId: true,
      stripePaymentIntentId: true,
      renewalMandateId: true,
      mandate: { select: { termsVersion: true, maxTotalPln: true, verifiedAt: true } },
    },
  });
  if (!payment) throw new NotFoundError('Płatność nie istnieje');
  const { userId, stripeSessionId, stripePaymentIntentId, renewalMandateId, mandate, ...summary } =
    payment;
  const internalProof = {
    ...(renewalMandateId && stripePaymentIntentId
      ? { renewalPaymentIntentId: stripePaymentIntentId }
      : {}),
    ...(mandate?.verifiedAt
      ? {
          verifiedMandate: { termsVersion: mandate.termsVersion, maxTotalPln: mandate.maxTotalPln },
        }
      : {}),
  };
  return { userId, stripeSessionId, internalProof, data: publicSummary(summary) };
}

export async function listPayments(
  db: PrismaClient,
  userId: string,
  { page, limit, status }: { page: number; limit: number; status?: PaymentStatus },
) {
  return db.$transaction(
    async (tx) => {
      const where = { userId, ...(status ? { status } : {}) };
      const [payments, total] = await Promise.all([
        tx.payment.findMany({
          where,
          select: paymentSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit,
          skip: (page - 1) * limit,
        }),
        tx.payment.count({ where }),
      ]);
      return { data: payments.map(publicSummary), meta: paginationMeta({ page, limit, total }) };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
