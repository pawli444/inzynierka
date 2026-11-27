import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { CheckoutPage } from './CheckoutPage';
import { PaymentReturnPage } from './PaymentReturnPage';
import { mealPlanFixture } from '../test/meal-plan-fixture';
import { getPlanBundle } from '../api/meal-plans';
import {
  getAddresses,
  addAddress,
  createOrder,
  getOrder,
  getCheckoutOptions,
  getPayment,
  openCheckout,
  validateDiscount,
} from '../api/checkout';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'checkout-test-owner' } }),
}));
vi.mock('../api/meal-plans', () => ({ getPlanBundle: vi.fn() }));
vi.mock('../api/checkout', async (original) => ({
  ...(await original<typeof import('../api/checkout')>()),
  getAddresses: vi.fn(),
  addAddress: vi.fn(),
  createOrder: vi.fn(),
  getOrder: vi.fn(),
  getCheckoutOptions: vi.fn(),
  getPayment: vi.fn(),
  openCheckout: vi.fn(),
  validateDiscount: vi.fn(),
}));
const planId = mealPlanFixture().plan.id,
  orderId = '00000000-0000-4000-8000-000000000020';
const address = {
  id: '00000000-0000-4000-8000-000000000030',
  street: 'Testowa 1',
  city: 'Warszawa',
  postalCode: '00-001',
  label: 'Dom',
  isDefault: true,
};
const second = {
  ...address,
  id: '00000000-0000-4000-8000-000000000031',
  street: 'Inna 2',
  isDefault: false,
};
const order = {
  id: orderId,
  orderNumber: 'NP-TEST',
  mealPlanId: planId,
  status: 'PENDING_PAYMENT' as const,
  totalPln: 35000,
  currency: 'PLN' as const,
  startDate: '2030-01-15T00:00:00.000Z',
  endDate: '2030-01-21T00:00:00.000Z',
  addressSnapshot: second,
};
const payment = {
  orderId,
  status: 'CREATED' as const,
  requiresReview: false,
  amountPln: 35000,
  currency: 'PLN' as const,
  sessionExpiresAt: '2099-01-01T00:00:00.000Z',
};
const clients: QueryClient[] = [];
beforeEach(() => {
  sessionStorage.clear();
  const bundle = mealPlanFixture();
  bundle.plan.status = 'ACCEPTED';
  vi.mocked(getPlanBundle).mockReset().mockResolvedValue(bundle);
  vi.mocked(getAddresses).mockReset().mockResolvedValue([address, second]);
  vi.mocked(addAddress).mockReset().mockResolvedValue(second);
  vi.mocked(createOrder).mockReset().mockResolvedValue({ id: orderId });
  vi.mocked(getOrder).mockReset().mockResolvedValue(order);
  vi.mocked(getCheckoutOptions)
    .mockReset()
    .mockResolvedValue({ eligibility: 'AVAILABLE', started: false, recurringConsent: null });
  vi.mocked(getPayment).mockReset().mockResolvedValue(payment);
  vi.mocked(validateDiscount).mockReset();
  vi.mocked(openCheckout)
    .mockReset()
    .mockRejectedValue(new Error('fixture stops before external redirect'));
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function mount(path = `/checkout?mealPlanId=${planId}`, returnPage = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        {returnPage ? <PaymentReturnPage cancelledReturn /> : <CheckoutPage />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('shows and sends the verified discount, then displays the saved amount for payment', async () => {
  vi.mocked(validateDiscount).mockResolvedValue({
    code: 'TEST10',
    subtotalPln: 35000,
    discountPln: 3500,
    totalPln: 31500,
  });
  vi.mocked(getOrder).mockResolvedValue({ ...order, totalPln: 31500, discountPln: 3500 });
  const user = mount();
  await user.type(await screen.findByLabelText('Kod rabatowy'), 'test10');
  expect(screen.getByRole('button', { name: 'Dalej do płatności' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Sprawdź kod' }));
  expect(await screen.findByText(/Rabat 35,00.*Do zapłaty 315,00/)).toBeVisible();
  expect(validateDiscount).toHaveBeenCalledWith(planId, 'TEST10');
  await user.click(screen.getByRole('checkbox', { name: /Akceptuję regulamin/ }));
  await user.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  expect(await screen.findByRole('heading', { name: 'Zamówienie NP-TEST' })).toBeVisible();
  expect(createOrder).toHaveBeenCalledWith(
    expect.objectContaining({
      mealPlanId: planId,
      discount: { code: 'TEST10', totalPln: 31500 },
    }),
  );
  expect(screen.getByText('315,00 zł')).toBeVisible();
});
it('requires terms and freezes the chosen address before creating an order', async () => {
  const user = mount();
  await screen.findByLabelText('Adres dostawy');
  await user.selectOptions(screen.getByLabelText('Adres dostawy'), second.id);
  await user.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Zaakceptuj regulamin');
  expect(createOrder).not.toHaveBeenCalled();
  await user.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  await user.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  await screen.findByRole('heading', { name: 'Zamówienie NP-TEST' });
  expect(createOrder).toHaveBeenCalledWith({
    mealPlanId: planId,
    addressId: second.id,
    key: expect.any(String),
  });
  expect(screen.getByText('Inna 2, 00-001 Warszawa')).toBeVisible();
  const paymentButton = await screen.findByRole('button', { name: 'Przejdź do Stripe' });
  expect(
    screen.queryByLabelText('Akceptuję regulamin wersji demonstracyjnej'),
  ).not.toBeInTheDocument();
  await waitFor(() => expect(paymentButton).toBeEnabled());
  await user.click(paymentButton);
  await waitFor(() => expect(openCheckout).toHaveBeenCalledWith(orderId, undefined));
});
it('keeps the same key/body after an ambiguous network failure and reload', async () => {
  vi.mocked(createOrder).mockRejectedValueOnce(new Error('network outage'));
  const user = mount();
  await screen.findByLabelText('Adres dostawy');
  await user.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  await user.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  await screen.findByRole('alert');
  const first = vi.mocked(createOrder).mock.calls[0][0];
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  const again = mount();
  await screen.findByLabelText('Adres dostawy');
  expect(screen.getByLabelText('Adres dostawy')).toBeDisabled();
  await again.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  await again.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  await screen.findByRole('heading', { name: 'Zamówienie NP-TEST' });
  expect(vi.mocked(createOrder).mock.calls[1][0]).toEqual(first);
});
it('adds an address with field validation before using it', async () => {
  const user = mount();
  await screen.findByLabelText('Adres dostawy');
  await user.click(screen.getByText('Dodaj nowy adres'));
  await user.click(screen.getByRole('button', { name: 'Zapisz adres' }));
  expect(await screen.findByText('Podaj ulicę i numer.')).toBeVisible();
  expect(addAddress).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText('Ulica i numer'), 'Inna 2');
  await user.type(screen.getByLabelText('Kod pocztowy'), '00-001');
  await user.type(screen.getByLabelText('Miejscowość'), 'Warszawa');
  await user.click(screen.getByRole('button', { name: 'Zapisz adres' }));
  await waitFor(() =>
    expect(addAddress).toHaveBeenCalledWith(
      { street: 'Inna 2', postalCode: '00-001', city: 'Warszawa' },
      expect.anything(),
    ),
  );
});
it('unlocks address selection only after a definitive validation rejection', async () => {
  const error = new AxiosError('invalid address');
  error.response = { status: 400, data: {} } as AxiosError['response'];
  vi.mocked(createOrder).mockRejectedValue(error);
  const user = mount();
  await screen.findByLabelText('Adres dostawy');
  await user.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  await user.click(screen.getByRole('button', { name: 'Dalej do płatności' }));
  await screen.findByRole('alert');
  expect(screen.getByLabelText('Adres dostawy')).not.toBeDisabled();
  expect(sessionStorage.getItem(`checkout:checkout-test-owner:${planId}`)).toBeNull();
});
it('a cancel return keeps the order and links back to checkout', async () => {
  mount(`/orders/cancel?orderId=${orderId}`, true);
  await screen.findByText(/Powrót ze Stripe nie anuluje/);
  expect(screen.getByText('Oczekuje na płatność')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Wróć do płatności' })).toHaveAttribute(
    'href',
    `/checkout?orderId=${orderId}`,
  );
  expect(openCheckout).not.toHaveBeenCalled();
});
it('requires explicit consent for renewals and carries a saved mandate when resuming', async () => {
  const user = mount(`/checkout?orderId=${orderId}`);
  expect(await screen.findByRole('radio', { name: 'Tylko ten tydzień' })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: 'Co tydzień w wersji testowej' }));
  await user.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  const pay = screen.getByRole('button', { name: 'Przejdź do Stripe' });
  expect(pay).toBeDisabled();
  const limit = screen.getByLabelText('Limit przyszłego tygodnia (zł)');
  await user.clear(limit);
  await user.type(limit, '420,50');
  await user.click(screen.getByRole('checkbox', { name: /Zgadzam się na automatyczne/ }));
  await user.click(pay);
  const mandate = { termsVersion: 'weekly-v1', accepted: true, maxTotalPln: 42050 } as const;
  await waitFor(() => expect(openCheckout).toHaveBeenCalledWith(orderId, mandate));
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.mocked(getCheckoutOptions).mockResolvedValue({
    eligibility: 'AVAILABLE',
    started: true,
    recurringConsent: mandate,
  });
  const again = mount(`/checkout?orderId=${orderId}`);
  const resume = await screen.findByRole('button', { name: 'Wróć do Stripe' });
  await again.click(screen.getByLabelText('Akceptuję regulamin wersji demonstracyjnej'));
  await again.click(resume);
  await waitFor(() => expect(openCheckout).toHaveBeenNthCalledWith(2, orderId, mandate));
});
it('shows confirmed payment only from the API and keeps local deadline separate from cancellation', async () => {
  vi.mocked(getPayment).mockResolvedValue({
    ...payment,
    sessionExpiresAt: '2000-01-01T00:00:00.000Z',
  });
  const user = mount(`/orders/success?orderId=${orderId}`, true);
  expect(await screen.findByText(/sam upływ czasu nie oznacza anulowania/)).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Wróć do płatności' })).not.toBeInTheDocument();
  expect(screen.getByText('Oczekuje na płatność')).toBeVisible();
  vi.mocked(getPayment).mockResolvedValue({ ...payment, status: 'SUCCEEDED' });
  vi.mocked(getOrder).mockResolvedValue({ ...order, status: 'CONFIRMED' });
  await user.click(screen.getByRole('button', { name: 'Odśwież status' }));
  expect(await screen.findByText('Płatność potwierdzona.')).toBeVisible();
  expect(screen.getByText('Potwierdzone')).toBeVisible();
});
