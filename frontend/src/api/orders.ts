import { z } from 'zod';
import { orderStatusSchema, type OrderStatus } from '@nutriplan/contracts';
import { api } from './http';
import { orderSummarySchema } from './checkout';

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
    cancellationStatus: z.enum(['PENDING', 'COMPLETED']).nullish(),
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
export async function cancelOrder({ id, reason }: { id: string; reason: string }) {
  return z
    .object({ cancellationStatus: z.enum(['PENDING', 'COMPLETED']) })
    .parse((await api.post(`/admin/orders/${id}/cancel`, { reason })).data.data);
}
export type AdminOrderFilters = {
  status?: OrderStatus;
  from?: string;
  to?: string;
  userId?: string;
};
export async function getAdminOrders(
  filters: AdminOrderFilters,
  page: number,
  signal?: AbortSignal,
) {
  const schema = z.object({
    data: z.array(
      orderSummarySchema.omit({ mealPlanId: true, addressSnapshot: true }).extend({
        userId: z.uuid(),
        createdAt: z.iso.datetime(),
      }),
    ),
    meta: z.object({ page: z.int(), total: z.int(), totalPages: z.int() }),
  });
  return schema.parse(
    (await api.get('/admin/orders', { params: { ...filters, page, limit: 10 }, signal })).data,
  );
}

export async function getAdminOrderStats(filters: AdminOrderFilters, signal?: AbortSignal) {
  const schema = z.object({
    data: z.array(
      z.object({
        date: z.iso.date(),
        status: orderStatusSchema,
        count: z.int().positive(),
        totalPln: z.int().nonnegative(),
      }),
    ),
    meta: z.object({ from: z.iso.date(), to: z.iso.date() }),
  });
  return schema.parse((await api.get('/admin/orders/stats', { params: filters, signal })).data);
}
export const customerOrderFilters = z
  .object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    status: orderStatusSchema.optional(),
  })
  .strict();
export async function getCustomerOrders(
  filters: z.infer<typeof customerOrderFilters>,
  signal?: AbortSignal,
) {
  return z
    .object({
      data: z.array(orderSummarySchema.omit({ mealPlanId: true, addressSnapshot: true })),
      meta: z.object({ page: z.number(), total: z.number(), totalPages: z.number() }),
    })
    .parse((await api.get('/orders', { params: { ...filters, limit: 10 }, signal })).data);
}
export async function getCustomerOrderDetails(id: string, signal?: AbortSignal) {
  const schema = orderSummarySchema.extend({
    days: z.array(
      z.object({
        date: z.iso.date(),
        totalPln: z.number().int(),
        items: z.array(
          z.object({
            id: z.uuid(),
            slot: z.string(),
            mealName: z.string(),
            quantity: z.number().int(),
            unitPricePln: z.number().int(),
          }),
        ),
      }),
    ),
  });
  return schema.parse((await api.get(`/orders/${id}`, { signal })).data.data);
}
