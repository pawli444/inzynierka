import { beforeEach, expect, it, vi } from 'vitest';
import { createOrder, openCheckout, loadCheckoutAttempt, storeCheckoutAttempt } from './checkout';
import { api } from './http';
vi.mock('./http', () => ({ api: { post: vi.fn() } }));
const id = '00000000-0000-4000-8000-000000000020',
  addressId = '00000000-0000-4000-8000-000000000030',
  key = '00000000-0000-4000-8000-000000000040';
beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(api.post).mockReset();
});
it('sends only plan/address IDs and a stable idempotency header when creating an order', async () => {
  vi.mocked(api.post).mockResolvedValue({ data: { data: { id } } });
  await createOrder({ mealPlanId: id, addressId, key });
  expect(api.post).toHaveBeenCalledWith(
    '/orders',
    { mealPlanId: id, addressId },
    { headers: { 'Idempotency-Key': key } },
  );
});
it('opens only HTTPS checkout.stripe.com sessions bound to the requested order', async () => {
  for (const url of [
    'http://checkout.stripe.com/test',
    'https://evil.test/pay',
    'https://checkout.stripe.com.evil.test/pay',
    'https://user@checkout.stripe.com/pay',
  ]) {
    vi.mocked(api.post).mockResolvedValue({
      data: { data: { orderId: id, url, amountPln: 35000, currency: 'PLN' } },
    });
    await expect(openCheckout(id)).rejects.toThrow();
  }
  vi.mocked(api.post).mockResolvedValue({
    data: {
      data: {
        orderId: id,
        url: 'https://checkout.stripe.com/c/pay/test',
        amountPln: 35000,
        currency: 'PLN',
      },
    },
  });
  expect(await openCheckout(id)).toMatchObject({ orderId: id, amountPln: 35000 });
  expect(api.post).toHaveBeenLastCalledWith('/payments/checkout', { orderId: id });
});
it('persists only scoped identifiers and recovers safely from missing or corrupt storage', () => {
  expect(loadCheckoutAttempt('user-a', id)).toBeNull();
  storeCheckoutAttempt('user-a', id, { key, addressId, orderId: id });
  expect(loadCheckoutAttempt('user-a', id)).toEqual({ key, addressId, orderId: id });
  expect(loadCheckoutAttempt('user-b', id)).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(`checkout:user-a:${id}`)!)).toEqual({
    key,
    addressId,
    orderId: id,
  });
  sessionStorage.setItem(`checkout:user-a:${id}`, 'corrupt');
  expect(loadCheckoutAttempt('user-a', id)).toBeNull();
});
