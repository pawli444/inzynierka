import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminRefundPanel } from './AdminRefundPanel';
import { getAdminPayment, refundPayment } from '../api/admin-payments';

vi.mock('../api/admin-payments', async (original) => ({
  ...(await original<typeof import('../api/admin-payments')>()),
  getAdminPayment: vi.fn(),
  refundPayment: vi.fn(),
}));
vi.mock('./ModalDialog', () => ({
  ModalDialog: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

const orderId = '00000000-0000-4000-8000-000000000101';
const paymentId = '00000000-0000-4000-8000-000000000102';
const adminId = '00000000-0000-4000-8000-000000000103';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

it('preserves the original partial refund request after an ambiguous failure and remount', async () => {
  const payment = {
    id: paymentId,
    amountPln: 10000,
    status: 'SUCCEEDED' as const,
    requiresReview: false,
    availableRefundPln: 10000,
    hasPendingRefund: false,
    refunds: [],
  };
  vi.mocked(getAdminPayment).mockResolvedValue(payment);
  vi.mocked(refundPayment)
    .mockRejectedValueOnce(new Error('Connection interrupted'))
    .mockResolvedValueOnce({
      id: '00000000-0000-4000-8000-000000000104',
      amountPln: 2500,
      status: 'PENDING',
    });
  const mount = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const result = render(
      <QueryClientProvider client={client}>
        <AdminRefundPanel orderId={orderId} adminId={adminId} cancellationPending={false} />
      </QueryClientProvider>,
    );
    return () => {
      result.unmount();
      client.clear();
    };
  };
  const user = userEvent.setup();
  const close = mount();
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Rodzaj zwrotu' }),
    'partial',
  );
  await user.type(screen.getByLabelText('Kwota (zł)'), '25,00');
  await user.click(screen.getByRole('button', { name: 'Przygotuj zwrot' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(refundPayment).not.toHaveBeenCalled();
  await user.click(dialog.getByRole('button', { name: 'Zleć zwrot' }));
  await screen.findByRole('alert');
  const [original] = vi.mocked(refundPayment).mock.calls[0];
  expect(original).toEqual({
    id: paymentId,
    request: { key: expect.any(String), body: { amountPln: 2500 } },
  });
  close();

  const closeAgain = mount();
  try {
    await user.click(await screen.findByRole('button', { name: 'Ponów to samo żądanie zwrotu' }));
    expect(await screen.findByText(/Zwrot .* Oczekuje na potwierdzenie/)).toBeInTheDocument();
    expect(vi.mocked(refundPayment).mock.calls[1][0]).toEqual(original);
  } finally {
    closeAgain();
  }
});
