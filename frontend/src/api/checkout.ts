import { z } from 'zod';
import axios from 'axios';
import { discountCodeSchema, MIN_PAYABLE_TOTAL_PLN, orderStatusSchema } from '@nutriplan/contracts';
import { api } from './http';
const addressFields = {
  street: z.string().trim().min(1, 'Podaj ulicę i numer.').max(200),
  city: z.string().trim().min(1, 'Podaj miejscowość.').max(100),
  postalCode: z.string().regex(/^\d{2}-\d{3}$/, 'Kod pocztowy: 00-000.'),
};
export const addressInputSchema = z.object(addressFields);
export type AddressInput = z.infer<typeof addressInputSchema>;
export const addressSchema = z.object({
  id: z.uuid(),
  ...addressFields,
  label: z.string(),
  isDefault: z.boolean(),
});
export type Address = z.infer<typeof addressSchema>;
export const orderSummarySchema = z.object({
  id: z.uuid(),
  orderNumber: z.string(),
  mealPlanId: z.uuid(),
  status: orderStatusSchema,
  totalPln: z.number().int(),
  discountPln: z.int().nonnegative().optional(),
  currency: z.literal('PLN'),
  startDate: z.iso.datetime(),
  endDate: z.iso.datetime(),
  addressSnapshot: z.object({ id: z.uuid(), ...addressFields }),
});
export type OrderSummary = z.infer<typeof orderSummarySchema>;
export async function getAddresses(signal?: AbortSignal) {
  return z.array(addressSchema).parse((await api.get('/users/me/addresses', { signal })).data.data);
}
export async function addAddress(input: AddressInput) {
  return addressSchema.parse((await api.post('/users/me/addresses', input)).data.data);
}
export async function updateAddress(
  id: string,
  input: Partial<AddressInput & Pick<Address, 'label' | 'isDefault'>>,
) {
  return addressSchema.parse((await api.patch(`/users/me/addresses/${id}`, input)).data.data);
}

export async function deleteAddress(id: string) {
  await api.delete(`/users/me/addresses/${id}`);
}
const discountSelectionSchema = z.object({
  code: discountCodeSchema,
  totalPln: z.int().min(MIN_PAYABLE_TOTAL_PLN),
});
const discountQuoteSchema = discountSelectionSchema
  .extend({
    subtotalPln: z.int().positive(),
    discountPln: z.int().positive(),
  })
  .refine(({ subtotalPln, discountPln, totalPln }) => subtotalPln - discountPln === totalPln);
export type DiscountQuote = z.infer<typeof discountQuoteSchema>;
export async function validateDiscount(mealPlanId: string, code: string) {
  const normalized = discountCodeSchema.parse(code);
  const response = await api.post('/orders/validate-discount', { mealPlanId, code: normalized });
  const quote = discountQuoteSchema.parse(response.data.data);
  if (quote.code !== normalized) throw new Error('Discount code mismatch');
  return quote;
}
export async function createOrder(input: {
  mealPlanId: string;
  addressId: string;
  key: string;
  discount?: Pick<DiscountQuote, 'code' | 'totalPln'>;
}) {
  return z.object({ id: z.uuid() }).parse(
    (
      await api.post(
        '/orders',
        {
          mealPlanId: input.mealPlanId,
          addressId: input.addressId,
          ...(input.discount
            ? { discountCode: input.discount.code, expectedTotalPln: input.discount.totalPln }
            : {}),
        },
        { headers: { 'Idempotency-Key': input.key } },
      )
    ).data.data,
  );
}
export async function getOrder(id: string, signal?: AbortSignal) {
  return orderSummarySchema.parse((await api.get(`/orders/${id}`, { signal })).data.data);
}
const recurringConsentSchema = z.object({
  termsVersion: z.literal('weekly-v1'),
  accepted: z.literal(true),
  maxTotalPln: z.int().positive(),
});
export type RecurringConsent = z.infer<typeof recurringConsentSchema>;

export async function getCheckoutOptions(orderId: string, signal?: AbortSignal) {
  return z
    .object({
      eligibility: z.enum(['UNAVAILABLE', 'DISABLED', 'MONDAY_REQUIRED', 'AVAILABLE']),
      started: z.boolean(),
      recurringConsent: recurringConsentSchema.nullable(),
    })
    .parse((await api.get(`/payments/${orderId}/options`, { signal })).data.data);
}

export async function openCheckout(orderId: string, recurringConsent?: RecurringConsent) {
  const result = z
    .object({
      orderId: z.uuid(),
      url: z.url(),
      amountPln: z.number().int(),
      currency: z.literal('PLN'),
    })
    .parse(
      (
        await api.post('/payments/checkout', {
          orderId,
          ...(recurringConsent && { recurringConsent }),
        })
      ).data.data,
    );
  const url = new URL(result.url);
  if (
    result.orderId !== orderId ||
    url.protocol !== 'https:' ||
    url.hostname !== 'checkout.stripe.com' ||
    url.username ||
    url.password
  )
    throw new Error('Invalid checkout destination');
  return result;
}
const paymentSchema = z.object({
  orderId: z.uuid(),
  status: z.enum(['CREATED', 'PROCESSING', 'SUCCEEDED', 'EXPIRED', 'FAILED', 'REFUNDED']),
  requiresReview: z.boolean(),
  amountPln: z.number().int(),
  currency: z.literal('PLN'),
  sessionExpiresAt: z.iso.datetime().nullable(),
});
export async function getPayment(orderId: string, signal?: AbortSignal) {
  try {
    const result = paymentSchema.parse(
      (await api.get(`/payments/${orderId}`, { signal })).data.data,
    );
    if (result.orderId !== orderId) throw new Error('Payment identity mismatch');
    return result;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  }
}
export interface CheckoutAttempt {
  key: string;
  addressId: string;
  orderId?: string;
  discount?: Pick<DiscountQuote, 'code' | 'totalPln'>;
}
export function loadCheckoutAttempt(userId: string, planId: string): CheckoutAttempt | null {
  try {
    return z
      .object({
        key: z.uuid(),
        addressId: z.uuid(),
        orderId: z.uuid().optional(),
        discount: discountSelectionSchema.optional(),
      })
      .parse(JSON.parse(sessionStorage.getItem(`checkout:${userId}:${planId}`) ?? 'null'));
  } catch {
    return null;
  }
}
export function storeCheckoutAttempt(userId: string, planId: string, attempt: CheckoutAttempt) {
  // Keep the immutable checkout inputs needed for an idempotent retry.
  sessionStorage.setItem(`checkout:${userId}:${planId}`, JSON.stringify(attempt));
}
