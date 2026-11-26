import { NotFoundError, paginationMeta } from '@nutriplan/common';
import { orderMealSlots, type OrderStatus } from '@nutriplan/contracts';
import {
  Prisma,
  type PrismaClient,
  type Order,
  type OrderItem,
} from './generated/prisma/client.ts';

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

type AdminFilters = { status?: OrderStatus; userId?: string; from?: Date; until?: Date };
export async function listAdminOrders(
  db: PrismaClient,
  { page, limit, status, userId, from, until }: AdminFilters & { page: number; limit: number },
) {
  const where = { status, userId, createdAt: { gte: from, lt: until } };
  return db.$transaction(
    async (tx) => {
      const [data, total] = await Promise.all([
        tx.order.findMany({
          where,
          select: { ...summarySelect, userId: true },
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

export async function adminOrderStats(
  db: PrismaClient,
  {
    from,
    until,
    status,
    userId,
  }: AdminFilters & {
    from: Date;
    until: Date;
  },
) {
  const rows = await db.$queryRaw<
    Array<{ date: string; status: OrderStatus; count: bigint; totalPln: bigint }>
  >`
    SELECT "createdAt"::date::text AS date, status, count(*) AS count,
      sum("totalPln") AS "totalPln"
    FROM "Order"
    WHERE "createdAt" >= ${from} AND "createdAt" < ${until}
      ${status ? Prisma.sql`AND status = ${status}::"OrderStatus"` : Prisma.empty}
      ${userId ? Prisma.sql`AND "userId" = ${userId}` : Prisma.empty}
    GROUP BY "createdAt"::date, status
    ORDER BY "createdAt"::date, status
  `;
  return rows.map((row) => ({ ...row, count: Number(row.count), totalPln: Number(row.totalPln) }));
}

export async function orderSnapshot(db: PrismaClient, id: string) {
  const order = await db.order.findUnique({
    where: { id },
    include: {
      items: { orderBy: [{ deliveryDate: 'asc' }, { slot: 'asc' }] },
      cancellation: { select: { actorId: true } },
    },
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
