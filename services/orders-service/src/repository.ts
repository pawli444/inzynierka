import { NotFoundError, paginationMeta } from '@nutriplan/common';
import { orderMealSlots, type OrderStatus } from '@nutriplan/contracts';
import type { PrismaClient, Order, OrderItem } from './generated/prisma/client.ts';

const summarySelect = {
  id: true,
  orderNumber: true,
  status: true,
  subtotalPln: true,
  deliveryFeePln: true,
  discountPln: true,
  totalPln: true,
  currency: true,
  startDate: true,
  endDate: true,
  createdAt: true,
  updatedAt: true,
} as const;
const slotRank: Record<string, number> = Object.fromEntries(
  orderMealSlots.map((slot, rank) => [slot, rank]),
);
export async function listOrders(
  db: PrismaClient,
  userId: string,
  { page, limit, status }: { page: number; limit: number; status?: OrderStatus },
) {
  return db.$transaction(
    async (tx) => {
      const where = { userId, ...(status ? { status } : {}) };
      const [data, total] = await Promise.all([
        tx.order.findMany({
          where,
          select: summarySelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit,
          skip: (page - 1) * limit,
        }),
        tx.order.count({ where }),
      ]);
      return { data, meta: paginationMeta({ page, limit, total }) };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export async function orderSnapshot(db: PrismaClient, id: string) {
  const order = await db.order.findUnique({
    where: { id },
    include: { items: { orderBy: [{ deliveryDate: 'asc' }, { slot: 'asc' }] } },
  });
  if (!order) throw new NotFoundError('Zamówienie nie istnieje');
  order.items.sort(
    (left, right) =>
      left.deliveryDate.getTime() - right.deliveryDate.getTime() ||
      (slotRank[left.slot] ?? 99) - (slotRank[right.slot] ?? 99) ||
      left.id.localeCompare(right.id),
  );
  return order;
}

export function publicOrderDetails(order: Order & { items: OrderItem[] }) {
  const days = new Map<string, { date: string; totalPln: number; items: OrderItem[] }>();
  for (const item of order.items) {
    const date = item.deliveryDate.toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, totalPln: 0, items: [] };
    day.items.push(item);
    day.totalPln += item.unitPricePln * item.quantity;
    days.set(date, day);
  }
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    mealPlanId: order.mealPlanId,
    status: order.status,
    subtotalPln: order.subtotalPln,
    deliveryFeePln: order.deliveryFeePln,
    discountPln: order.discountPln,
    totalPln: order.totalPln,
    currency: order.currency,
    startDate: order.startDate,
    endDate: order.endDate,
    addressSnapshot: order.addressSnapshot,
    days: [...days.values()],
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
