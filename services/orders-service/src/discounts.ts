import { AppError, ValidationError } from '@nutriplan/common';
import {
  MAX_ORDER_TOTAL_PLN,
  MIN_PAYABLE_TOTAL_PLN,
  discountCodeSchema,
} from '@nutriplan/contracts';
import { z } from 'zod';
import type { DiscountCode, Prisma, PrismaClient } from './generated/prisma/client.ts';

export const discountRules = z
  .object({
    type: z.enum(['PERCENT', 'FIXED']),
    value: z.int().min(1).max(MAX_ORDER_TOTAL_PLN),
    startsAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    expiresAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    maxUses: z.int().min(1).max(2_147_483_647),
    maxUsesPerUser: z.int().min(1).max(2_147_483_647),
    minimumOrderPln: z.int().min(0).max(MAX_ORDER_TOTAL_PLN),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine(
    (value) =>
      value.startsAt < value.expiresAt &&
      value.maxUsesPerUser <= value.maxUses &&
      (value.type !== 'PERCENT' || value.value <= 100),
  );
export const createDiscountBody = discountRules.safeExtend({ code: discountCodeSchema });
export const discountQuoteBody = z
  .object({
    mealPlanId: z.uuid().transform((id) => id.toLowerCase()),
    code: discountCodeSchema,
  })
  .strict();

function discountAmount(discount: DiscountCode, subtotalPln: number) {
  if (subtotalPln < discount.minimumOrderPln)
    throw new ValidationError('Wartość posiłków jest za niska dla tego kodu.');
  const amount =
    discount.type === 'PERCENT' ? Math.floor((subtotalPln * discount.value) / 100) : discount.value;
  if (amount <= 0 || subtotalPln - amount < MIN_PAYABLE_TOTAL_PLN)
    throw new ValidationError('Kod nie pozostawia wymaganej kwoty do zapłaty.');
  return amount;
}

const unavailableCode = () => new ValidationError('Kod rabatowy jest niedostępny lub wygasł.');

export async function discountQuote(
  db: Prisma.TransactionClient,
  code: string,
  userId: string,
  subtotalPln: number,
  { lock = false, expectedTotalPln }: { lock?: boolean; expectedTotalPln?: number } = {},
) {
  if (lock) {
    // Serialize checkouts on the coupon row, including its usage check.
    const rows = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "DiscountCode" WHERE code = ${code} FOR UPDATE
    `;
    if (!rows.length) throw unavailableCode();
  }
  const discount = await db.discountCode.findUnique({ where: { code } });
  const now = new Date();
  if (!discount?.enabled || discount.startsAt > now || discount.expiresAt <= now)
    throw unavailableCode();
  const discountPln = discountAmount(discount, subtotalPln);
  const discountCodeId = discount.id;
  const [uses, userUses] = await Promise.all([
    db.order.count({ where: { discountCodeId } }),
    db.order.count({ where: { discountCodeId, userId } }),
  ]);
  if (uses >= discount.maxUses || userUses >= discount.maxUsesPerUser)
    throw new ValidationError('Limit użyć kodu rabatowego został wyczerpany.');
  const totalPln = subtotalPln - discountPln;
  if (expectedTotalPln !== undefined && totalPln !== expectedTotalPln)
    throw new AppError('Kwota po rabacie zmieniła się. Sprawdź kod ponownie.', {
      code: 'DISCOUNT_CHANGED',
      statusCode: 409,
    });
  return { discountCodeId, code, subtotalPln, discountPln, totalPln };
}

export const listDiscountCodes = (db: PrismaClient, page: number, limit: number) =>
  db.$transaction(
    [
      db.discountCode.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { _count: { select: { orders: true } } },
      }),
      db.discountCode.count(),
    ],
    { isolationLevel: 'RepeatableRead' },
  );
