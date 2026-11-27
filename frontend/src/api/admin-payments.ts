import { z } from 'zod';
import { api } from './http';
import { paymentStatus } from './billing';

const refundStatus = z.enum(['REQUESTED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED']);
const refundSchema = z.object({
  id: z.uuid(),
  status: refundStatus,
  amountPln: z.int().positive(),
});
const paymentSchema = z.object({
  id: z.uuid(),
  amountPln: z.int().positive(),
  status: paymentStatus,
  requiresReview: z.boolean(),
  hasPendingRefund: z.boolean(),
  availableRefundPln: z.int().nonnegative(),
  refunds: z.array(refundSchema.extend({ createdAt: z.iso.datetime() })),
});
export const refundRequestSchema = z.object({
  key: z.uuid(),
  body: z.union([z.object({ full: z.literal(true) }), z.object({ amountPln: z.int().positive() })]),
});
export type RefundRequest = z.infer<typeof refundRequestSchema>;
export async function getAdminPayment(orderId: string, signal?: AbortSignal) {
  return paymentSchema.parse(
    (await api.get(`/admin/payments/orders/${orderId}`, { signal })).data.data,
  );
}
export async function refundPayment({ id, request }: { id: string; request: RefundRequest }) {
  return refundSchema.parse(
    (
      await api.post(`/admin/payments/${id}/refund`, request.body, {
        headers: { 'Idempotency-Key': request.key },
      })
    ).data.data,
  );
}
