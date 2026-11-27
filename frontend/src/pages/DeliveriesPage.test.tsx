import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { getMyDeliveries } from '../api/routes';
import { DeliveriesPage } from './DeliveriesPage';

vi.mock('../api/routes', () => ({ getMyDeliveries: vi.fn(), rescheduleDelivery: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'fixture-customer' } }),
}));

it('presents the delivery status and the latest estimated arrival', async () => {
  vi.mocked(getMyDeliveries).mockResolvedValue({
    data: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        orderId: '00000000-0000-4000-8000-000000000002',
        deliveryDate: '2030-01-15',
        status: 'IN_TRANSIT',
        timeWindowFrom: '06:00',
        timeWindowTo: '10:00',
        estimatedAt: '2030-01-15T08:25:00.000Z',
        deliveredAt: null,
      },
    ],
    meta: { page: 1, limit: 25, hasNextPage: false },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <DeliveriesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('W drodze')).toBeInTheDocument();
  expect(screen.getByText('Przewidywany przyjazd 08:25 UTC')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Zobacz zamówienie' })).toHaveAttribute(
    'href',
    '/orders/00000000-0000-4000-8000-000000000002',
  );
});
