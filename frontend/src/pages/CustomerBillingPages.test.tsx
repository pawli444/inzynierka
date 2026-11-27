import { expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PaymentsPage, SubscriptionsPage } from './CustomerBillingPages';
import {
  listPayments,
  listSubscriptions,
  updateSubscription,
  type Subscription,
} from '../api/billing';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-customer' } }) }));
vi.mock('../api/billing', async (original) => ({
  ...(await original<typeof import('../api/billing')>()),
  listPayments: vi.fn(),
  listSubscriptions: vi.fn(),
  updateSubscription: vi.fn(),
}));

const id = '00000000-0000-4000-8000-000000000001';
const orderId = '00000000-0000-4000-8000-000000000002';
const createdAt = '2030-01-15T08:00:00.000Z';
const meta = { page: 1, totalPages: 1 };

function mount(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

it('shows a payment and filters the server list by status', async () => {
  vi.mocked(listPayments)
    .mockResolvedValueOnce({
      data: [
        {
          id,
          orderId,
          status: 'SUCCEEDED',
          amountPln: 12345,
          currency: 'PLN',
          createdAt,
          requiresReview: false,
        },
      ],
      meta,
    })
    .mockResolvedValueOnce({ data: [], meta: { ...meta, totalPages: 0 } });
  const user = mount(<PaymentsPage />);
  expect(await screen.findByRole('link', { name: 'Zobacz zamówienie' })).toHaveAttribute(
    'href',
    `/orders/${orderId}`,
  );
  expect(screen.getByText('Opłacona', { selector: '.status-badge' })).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Status płatności'), 'FAILED');
  expect(await screen.findByText('Brak płatności dla wybranego filtra.')).toBeInTheDocument();
  expect(listPayments).toHaveBeenLastCalledWith(1, 'FAILED', expect.any(AbortSignal));
});

it('requires confirmation and updates an active subscription through pause and cancellation', async () => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  let current: Subscription = {
    id,
    initialOrderId: orderId,
    status: 'ACTIVE',
    frequency: 'WEEKLY',
    maxTotalPln: 40000,
    nextWeekStart: createdAt,
    nextRenewalAt: createdAt,
  };
  vi.mocked(listSubscriptions).mockImplementation(async () => ({ data: [current], meta }));
  vi.mocked(updateSubscription).mockImplementation(async ({ action }) => {
    current = { ...current, status: action === 'pause' ? 'PAUSED' : 'CANCELLED' };
    return current;
  });
  const user = mount(<SubscriptionsPage />);
  await user.click(await screen.findByRole('button', { name: 'Wstrzymaj' }));
  let dialog = within(screen.getByRole('dialog'));
  expect(updateSubscription).not.toHaveBeenCalled();
  await user.click(dialog.getByRole('button', { name: 'Wróć' }));
  expect(updateSubscription).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Wstrzymaj' }));
  dialog = within(screen.getByRole('dialog'));
  await user.click(dialog.getByRole('button', { name: 'Wstrzymaj subskrypcję' }));
  expect(await screen.findByText('Wstrzymana')).toBeInTheDocument();
  expect(updateSubscription).toHaveBeenCalledWith({ id, action: 'pause' }, expect.anything());
  await user.click(screen.getByRole('button', { name: 'Zakończ' }));
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Zakończ subskrypcję' }),
  );
  expect(await screen.findByText('Zakończona')).toBeInTheDocument();
  expect(updateSubscription).toHaveBeenCalledWith({ id, action: 'cancel' }, expect.anything());
  expect(screen.queryByRole('button', { name: 'Zakończ' })).not.toBeInTheDocument();
});
