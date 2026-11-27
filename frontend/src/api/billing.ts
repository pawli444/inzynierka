import { z } from 'zod';
import { api } from './http';

const meta = z.object({ page: z.int().positive(), totalPages: z.int().nonnegative() });
export const paymentStatus = z.enum([
  'CREATED',
  'PROCESSING',
  'SUCCEEDED',
  'EXPIRED',
  'FAILED',
  'REFUNDED',
]);
const payment = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  status: paymentStatus,
  amountPln: z.int().nonnegative(),
  currency: z.literal('PLN'),
  createdAt: z.iso.datetime(),
  requiresReview: z.boolean(),
});
const subscription = z.object({
  id: z.uuid(),
  initialOrderId: z.uuid(),
  status: z.enum(['ACTIVE', 'PAUSED', 'CANCELLED']),
  frequency: z.literal('WEEKLY'),
  maxTotalPln: z.int().positive(),
  nextWeekStart: z.iso.datetime(),
  nextRenewalAt: z.iso.datetime(),
});
export type Subscription = z.infer<typeof subscription>;
export type SubscriptionAction = 'pause' | 'cancel';

export async function listPayments(
  page: number,
  status?: z.infer<typeof paymentStatus>,
  signal?: AbortSignal,
) {
  return z
    .object({ data: z.array(payment), meta })
    .parse((await api.get('/payments', { params: { page, status }, signal })).data);
}

export async function listSubscriptions(page: number, signal?: AbortSignal) {
  return z
    .object({ data: z.array(subscription), meta })
    .parse((await api.get('/subscriptions', { params: { page }, signal })).data);
}

export async function updateSubscription({
  id,
  action,
}: {
  id: string;
  action: SubscriptionAction;
}) {
  return subscription.parse((await api.post(`/subscriptions/${id}/${action}`)).data.data);
}
