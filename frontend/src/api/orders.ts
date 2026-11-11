import { z } from 'zod';
import { orderStatusSchema, type OrderStatus } from '@nutriplan/contracts';
import { api } from './http';

export const orderStatusLabels: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Oczekuje na płatność',
  PAID: 'Opłacone',
  CONFIRMED: 'Potwierdzone',
  IN_PREPARATION: 'W przygotowaniu',
  OUT_FOR_DELIVERY: 'W dostawie',
  DELIVERED: 'Dostarczone',
  CANCELLED: 'Anulowane',
  REFUNDED: 'Zwrócone',
};
const historySchema = z.object({
  data: z.array(
    z.object({
      id: z.string().uuid(),
      from: orderStatusSchema.nullable(),
      to: orderStatusSchema,
      reason: z.string().nullable(),
      sequence: z.number().int().positive(),
      actorId: z.string().nullable(),
      sourceEventId: z.string().nullable(),
      createdAt: z.string().datetime(),
    }),
  ),
  meta: z.object({
    orderId: z.string().uuid(),
    orderNumber: z.string(),
    status: orderStatusSchema,
    allowedNextStatuses: z.array(orderStatusSchema),
  }),
});
export async function getOrderHistory(id: string, signal?: AbortSignal) {
  return historySchema.parse((await api.get(`/orders/${id}/history`, { signal })).data);
}
export async function changeOrderStatus(input: {
  id: string;
  status: OrderStatus;
  expectedStatus: OrderStatus;
  reason: string;
}) {
  const { id, ...body } = input;
  return (await api.patch(`/admin/orders/${id}/status`, body)).data;
}
