import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OrdersPage, OrderDetailsPage } from './OrdersPage';
import { getCustomerOrders, getCustomerOrderDetails, getOrderHistory } from '../api/orders';
import { getPayment } from '../api/checkout';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'customer-orders-user' } }),
}));
vi.mock('../api/orders', async (original) => ({
  ...(await original<typeof import('../api/orders')>()),
  getCustomerOrders: vi.fn(),
  getCustomerOrderDetails: vi.fn(),
  getOrderHistory: vi.fn(),
}));
vi.mock('../api/checkout', async (original) => ({
  ...(await original<typeof import('../api/checkout')>()),
  getPayment: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000010';
const order = {
  id,
  orderNumber: 'NP-TEST',
  mealPlanId: id,
  status: 'CONFIRMED' as const,
  totalPln: 35000,
  currency: 'PLN' as const,
  startDate: '2030-01-15T00:00:00.000Z',
  endDate: '2030-01-21T00:00:00.000Z',
  addressSnapshot: { id, street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
  days: [
    {
      date: '2030-01-15',
      totalPln: 5000,
      items: [{ id, slot: 'LUNCH', mealName: 'Zapisany obiad', quantity: 1, unitPricePln: 1000 }],
    },
  ],
};
function history(status: 'CONFIRMED' | 'PENDING_PAYMENT' = 'CONFIRMED') {
  return {
    data: [
      {
        id,
        from: null,
        to: 'PENDING_PAYMENT' as const,
        reason: 'Utworzenie',
        sequence: 1,
        actorId: null,
        sourceEventId: null,
        createdAt: '2030-01-01T10:00:00.000Z',
      },
      ...(status === 'CONFIRMED'
        ? [
            {
              id: '00000000-0000-4000-8000-000000000011',
              from: 'PAID' as const,
              to: 'CONFIRMED' as const,
              reason: 'Potwierdzono wpłatę',
              sequence: 3,
              actorId: null,
              sourceEventId: id,
              createdAt: '2030-01-01T10:01:00.000Z',
            },
          ]
        : []),
    ],
    meta: { orderId: id, orderNumber: 'NP-TEST', status, allowedNextStatuses: [] },
  };
}
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.mocked(getCustomerOrders)
    .mockReset()
    .mockResolvedValue({ data: [order], meta: { page: 1, total: 21, totalPages: 3 } });
  vi.mocked(getCustomerOrderDetails).mockReset().mockResolvedValue(order);
  vi.mocked(getOrderHistory).mockReset().mockResolvedValue(history());
  vi.mocked(getPayment).mockReset().mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function mount(path = '/orders') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderDetailsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('lists only API results, combines status with pagination and links to details', async () => {
  const user = mount('/orders?status=CONFIRMED&page=2');
  await screen.findByRole('link', { name: 'NP-TEST' });
  expect(getCustomerOrders).toHaveBeenCalledWith(
    { status: 'CONFIRMED', page: 2 },
    expect.any(AbortSignal),
  );
  await user.selectOptions(screen.getByLabelText('Status zamówienia'), 'CANCELLED');
  await waitFor(() =>
    expect(getCustomerOrders).toHaveBeenLastCalledWith(
      { status: 'CANCELLED', page: 1 },
      expect.any(AbortSignal),
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Następna' }));
  await waitFor(() =>
    expect(getCustomerOrders).toHaveBeenLastCalledWith(
      { status: 'CANCELLED', page: 2 },
      expect.any(AbortSignal),
    ),
  );
  await user.click(screen.getByRole('link', { name: 'NP-TEST' }));
  expect(await screen.findByRole('heading', { name: 'Historia statusów' })).toBeVisible();
});
it('renders the actual ordered history and frozen snapshot without a repeat-purchase or cancellation action', async () => {
  const user = mount(`/orders/${id}`);
  await screen.findByRole('heading', { name: 'Zamówienie NP-TEST' });
  const timeline = screen.getByRole('heading', { name: 'Historia statusów' }).parentElement!;
  expect(
    within(timeline)
      .getAllByRole('heading', { level: 3 })
      .map((element) => element.textContent),
  ).toEqual(['Oczekuje na płatność', 'Potwierdzone']);
  expect(screen.getByText('Testowa 1, 00-001 Warszawa')).toBeVisible();
  await user.click(screen.getByText(/15 stycznia 2030/, { selector: 'summary' }));
  expect(screen.getByText('Obiad: Zapisany obiad')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Zaplanuj nowy zakup' })).toHaveAttribute(
    'href',
    '/meal-plan',
  );
  expect(
    screen.queryByRole('button', { name: /anuluj|zwrot|kup ponownie/i }),
  ).not.toBeInTheDocument();
});
it.each([
  ['CREATED', 'Termin sesji minął'],
  ['EXPIRED', 'Stripe potwierdził wygaśnięcie sesji'],
])('distinguishes overdue %s payment from confirmed cancellation', async (status, text) => {
  vi.mocked(getCustomerOrderDetails).mockResolvedValue({ ...order, status: 'PENDING_PAYMENT' });
  vi.mocked(getOrderHistory).mockResolvedValue(history('PENDING_PAYMENT'));
  vi.mocked(getPayment).mockResolvedValue({
    orderId: id,
    status: status as 'CREATED' | 'EXPIRED',
    requiresReview: false,
    amountPln: 35000,
    currency: 'PLN',
    sessionExpiresAt: '2000-01-01T00:00:00.000Z',
  });
  mount(`/orders/${id}`);
  expect(await screen.findByText(new RegExp(text))).toBeVisible();
  expect(screen.queryByText('Anulowane')).not.toBeInTheDocument();
});
it('keeps order history visible when the payment API is unavailable', async () => {
  vi.mocked(getCustomerOrderDetails).mockResolvedValue({ ...order, status: 'PENDING_PAYMENT' });
  vi.mocked(getOrderHistory).mockResolvedValue(history('PENDING_PAYMENT'));
  vi.mocked(getPayment).mockRejectedValue(new Error('offline'));
  mount(`/orders/${id}`);
  expect(await screen.findByText(/Historia zamówienia pozostaje dostępna/)).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Historia statusów' })).toBeVisible();
});
it('handles empty results, invalid filters and inaccessible details', async () => {
  vi.mocked(getCustomerOrders).mockResolvedValue({
    data: [],
    meta: { page: 1, total: 0, totalPages: 0 },
  });
  mount();
  expect(await screen.findByText(/Brak zamówień/)).toBeVisible();
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.mocked(getCustomerOrders).mockClear();
  mount('/orders?status=UNKNOWN');
  expect(screen.getByRole('alert')).toHaveTextContent('Nieprawidłowe filtry');
  expect(getCustomerOrders).not.toHaveBeenCalled();
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.mocked(getCustomerOrderDetails).mockRejectedValue(new Error('forbidden'));
  mount(`/orders/${id}`);
  expect(await screen.findByRole('alert')).toHaveTextContent('nie masz do niego dostępu');
});
