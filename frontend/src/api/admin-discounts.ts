import { z } from 'zod';
import { MAX_ORDER_TOTAL_PLN, discountCodeSchema } from '@nutriplan/contracts';
import { api } from './http';

export const discountTypes = z.enum(['PERCENT', 'FIXED']);
export const discountRules = z.object({
  type: discountTypes,
  value: z.int().min(1).max(MAX_ORDER_TOTAL_PLN),
  startsAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  maxUses: z.int().min(1).max(2_147_483_647),
  maxUsesPerUser: z.int().min(1).max(2_147_483_647),
  minimumOrderPln: z.int().min(0).max(MAX_ORDER_TOTAL_PLN),
  enabled: z.boolean(),
});
export type DiscountRules = z.infer<typeof discountRules>;
export { discountCodeSchema };
const discount = discountRules.extend({
  id: z.uuid(),
  code: z.string(),
  uses: z.int().nonnegative(),
});
export type Discount = z.infer<typeof discount>;

const path = '/admin/orders/discounts';
export async function getDiscounts(page: number, signal?: AbortSignal) {
  return z
    .object({
      data: z.array(discount),
      meta: z.object({ totalPages: z.int().nonnegative() }),
    })
    .parse((await api.get(path, { params: { page }, signal })).data);
}

export async function getDiscount(id: string, signal?: AbortSignal) {
  return discount.parse((await api.get(`${path}/${id}`, { signal })).data.data);
}

export async function saveDiscount(input: {
  rules: DiscountRules;
  target: { id: string } | { code: string };
}) {
  if ('id' in input.target) await api.put(`${path}/${input.target.id}`, input.rules);
  else await api.post(path, { ...input.rules, code: input.target.code });
}

export async function disableDiscount(id: string) {
  await api.delete(`${path}/${id}`);
}
