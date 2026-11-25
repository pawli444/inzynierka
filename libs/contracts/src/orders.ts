import { z } from 'zod';

/** Maximum for a new order, in grosz. */
export const MAX_ORDER_TOTAL_PLN = 500_000;
/** Local Stripe Checkout settlement is PLN, in grosz. */
export const MIN_PAYABLE_TOTAL_PLN = 200;
export const discountCodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[a-z0-9_-]+$/i)
  .transform((code) => code.toUpperCase());

export const orderMealSlots = [
  'BREAKFAST',
  'SECOND_BREAKFAST',
  'LUNCH',
  'SNACK',
  'DINNER',
] as const;

export const orderStatuses = [
  'PENDING_PAYMENT',
  'PAID',
  'CONFIRMED',
  'IN_PREPARATION',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'REFUNDED',
] as const;
export const orderStatusSchema = z.enum(orderStatuses);
export type OrderStatus = z.infer<typeof orderStatusSchema>;
