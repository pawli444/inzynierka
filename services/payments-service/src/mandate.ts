import type Stripe from 'stripe';
import { z } from 'zod';
import { MAX_ORDER_TOTAL_PLN, MIN_PAYABLE_TOTAL_PLN } from '@nutriplan/contracts';
import type { Payment, Prisma } from './generated/prisma/client.ts';

export const recurringConsentSchema = z
  .object({
    termsVersion: z.literal('weekly-v1'),
    accepted: z.literal(true),
    maxTotalPln: z.int().min(MIN_PAYABLE_TOTAL_PLN).max(MAX_ORDER_TOTAL_PLN),
  })
  .strict();

export type RecurringConsent = z.infer<typeof recurringConsentSchema>;

export async function verifySavedMethod(
  tx: Prisma.TransactionClient,
  payment: Payment,
  session: Stripe.Checkout.Session,
  observedAt: Date,
) {
  const consent = await tx.paymentMandate.findUnique({ where: { paymentId: payment.id } });
  if (!consent || consent.verifiedAt || observedAt < consent.consentedAt) return;
  const intent = session.payment_intent;
  const customer = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  if (!intent || typeof intent === 'string' || !customer || !/^cus_[A-Za-z0-9_]+$/.test(customer))
    return;
  const intentCustomer =
    typeof intent.customer === 'string' ? intent.customer : intent.customer?.id;
  const method =
    typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id;
  if (
    intent.livemode !== false ||
    intent.status !== 'succeeded' ||
    intent.setup_future_usage !== 'off_session' ||
    intent.amount !== payment.amountPln ||
    intent.amount_received !== payment.amountPln ||
    intent.currency !== 'pln' ||
    intentCustomer !== customer ||
    !method ||
    !/^pm_[A-Za-z0-9_]+$/.test(method) ||
    intent.metadata?.paymentId !== payment.id ||
    intent.metadata?.orderId !== payment.orderId ||
    intent.metadata?.userId !== payment.userId
  )
    return;
  await tx.paymentMandate.update({
    where: { paymentId: payment.id },
    data: { stripeCustomerId: customer, stripePaymentMethodId: method, verifiedAt: observedAt },
  });
}
