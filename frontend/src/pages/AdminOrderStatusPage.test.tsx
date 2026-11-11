import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError, AxiosHeaders } from 'axios';
import type { OrderStatus } from '@nutriplan/contracts';
import { AdminOrderStatusPage } from './AdminOrderStatusPage';
import { getOrderHistory, changeOrderStatus } from '../api/orders';

const orderId = 'b9c8b471-869b-4b8f-9a63-6ac9a27c5327';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'test-administrator', role: 'ADMIN' } }),
}));
vi.mock('../api/orders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/orders')>()),
  getOrderHistory: vi.fn(),
  changeOrderStatus: vi.fn(),
}));
const getHistory = vi.mocked(getOrderHistory);
const changeStatus = vi.mocked(changeOrderStatus);
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
beforeEach(() => {
  getHistory.mockReset();
  changeStatus.mockReset();
});
function view(status: OrderStatus = 'CONFIRMED') {
  return {
    data: [
      {
        id: orderId,
        from: 'PAID' as const,
        to: status,
        reason: 'Potwierdzono płatność',
        sequence: 2,
        actorId: null,
        sourceEventId: orderId,
        createdAt: '2026-11-11T12:00:00.000Z',
      },
    ],
    meta: {
      orderId,
      orderNumber: 'NP-2026-000123',
      status,
      allowedNextStatuses: (status === 'CONFIRMED'
        ? ['IN_PREPARATION']
        : status === 'IN_PREPARATION'
          ? ['OUT_FOR_DELIVERY']
          : []) as OrderStatus[],
    },
  };
}
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <AdminOrderStatusPage />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
async function load(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Identyfikator zamówienia'), orderId.toUpperCase());
  await user.click(screen.getByRole('button', { name: 'Pokaż zamówienie' }));
  await screen.findByRole('heading', { name: 'NP-2026-000123' });
}

it('validates the identifier before loading and sends the canonical UUID', async () => {
  getHistory.mockResolvedValue(view());
  const user = mount();
  await user.type(screen.getByLabelText('Identyfikator zamówienia'), 'invalid');
  await user.click(screen.getByRole('button', { name: 'Pokaż zamówienie' }));
  expect(
    screen.getByText('Podaj pełny identyfikator zamówienia w formacie UUID.'),
  ).toBeInTheDocument();
  expect(getHistory).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText('Identyfikator zamówienia'));
  await load(user);
  expect(getHistory).toHaveBeenCalledWith(orderId, expect.any(AbortSignal));
});

it('requires a reason, disables duplicate submission and sends the expected previous state', async () => {
  getHistory.mockResolvedValueOnce(view()).mockResolvedValue(view('IN_PREPARATION'));
  let finish!: () => void;
  changeStatus.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const user = mount();
  await load(user);
  const submit = screen.getByRole('button', { name: 'Zmień na: W przygotowaniu' });
  expect(submit).toBeDisabled();
  await user.type(screen.getByLabelText('Powód zmiany'), '  Przekazano do kuchni  ');
  await user.click(submit);
  await user.click(submit);
  expect(changeStatus).toHaveBeenCalledTimes(1);
  expect(changeStatus).toHaveBeenCalledWith(
    {
      id: orderId,
      status: 'IN_PREPARATION',
      expectedStatus: 'CONFIRMED',
      reason: 'Przekazano do kuchni',
    },
    expect.anything(),
  );
  expect(submit).toBeDisabled();
  finish();
  expect(await screen.findByText('Zapisano zmianę statusu.')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Zmień na: W dostawie' })).toBeDisabled();
  expect(screen.getByLabelText('Powód zmiany')).toHaveValue('');
});

it('refreshes after a conflict and never offers manual delivery completion', async () => {
  getHistory.mockResolvedValueOnce(view()).mockResolvedValue(view('OUT_FOR_DELIVERY'));
  const request = { headers: new AxiosHeaders() };
  changeStatus.mockRejectedValue(
    new AxiosError('Conflict', 'ERR_BAD_REQUEST', request, undefined, {
      config: request,
      headers: {},
      status: 409,
      statusText: 'Conflict',
      data: {},
    }),
  );
  const user = mount();
  await load(user);
  await user.type(screen.getByLabelText('Powód zmiany'), 'Spóźnione żądanie');
  await user.click(screen.getByRole('button', { name: 'Zmień na: W przygotowaniu' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Status zamówienia zmienił się');
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /^Zmień na:/ })).not.toBeInTheDocument(),
  );
  expect(getHistory).toHaveBeenCalledTimes(2);
});

it('clears the loaded order as soon as its identifier is edited', async () => {
  getHistory.mockResolvedValue(view());
  const user = mount();
  await load(user);
  await user.type(screen.getByLabelText('Identyfikator zamówienia'), 'a');
  expect(screen.queryByRole('heading', { name: 'NP-2026-000123' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Zmień na:/ })).not.toBeInTheDocument();
});
