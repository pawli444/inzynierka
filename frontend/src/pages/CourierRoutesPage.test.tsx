import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError } from 'axios';
import { CourierRoutePage } from './CourierRoutePage';
import { AdminRoutesPage } from './AdminRoutesPage';
import * as api from '../api/routes';
import { courierFixture, courierId, routeId } from '../test/courier-fixture';
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator' } }) }));
vi.mock('../api/routes', async (original) => ({
  ...(await original<typeof import('../api/routes')>()),
  getTodayRoute: vi.fn(),
  startCourierRoute: vi.fn(),
  completeCourierStop: vi.fn(),
  getCouriers: vi.fn(),
  getDailyDeliveries: vi.fn(),
  generateCourierRoute: vi.fn(),
}));
const clients: QueryClient[] = [];
beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});
function mount(admin = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        {admin ? <AdminRoutesPage /> : <CourierRoutePage />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('starts a route, permits only the next stop and refreshes progress after delivery', async () => {
  let data = courierFixture();
  vi.mocked(api.getTodayRoute).mockImplementation(async () => data);
  vi.mocked(api.startCourierRoute).mockImplementation(
    async () => (data = courierFixture('IN_PROGRESS')),
  );
  vi.mocked(api.completeCourierStop).mockImplementation(async () => {
    data = structuredClone(data);
    data.stops[0].status = 'DELIVERED';
    data.stops[0].completedAt = '2030-01-15T06:15:00.000Z';
    return data;
  });
  const user = mount();
  await user.click(await screen.findByRole('button', { name: 'Rozpocznij trasę' }));
  expect(api.startCourierRoute).toHaveBeenCalledWith(routeId, expect.anything());
  const deliver = await screen.findByRole('button', { name: 'Potwierdź dostarczenie' });
  expect(within(deliver.closest('li')!).getByText('Testowa 1')).toBeInTheDocument();
  await waitFor(() => expect(deliver).toBeEnabled());
  await user.click(deliver);
  await waitFor(() =>
    expect(api.completeCourierStop).toHaveBeenCalledWith(
      { routeId, stopId: data.stops[0].id },
      expect.anything(),
    ),
  );
  expect(await screen.findByText(/Zrealizowano 1 z 2/)).toBeInTheDocument();
  const next = await screen.findByRole('button', { name: 'Potwierdź dostarczenie' });
  expect(within(next.closest('li')!).getByText('Testowa 2')).toBeInTheDocument();
  expect(screen.getByText(/odległości są syntetyczne/)).toBeInTheDocument();
});
it('shows an empty day and a readable API outage', async () => {
  vi.mocked(api.getTodayRoute)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('offline'));
  const user = mount();
  expect(await screen.findByText(/Nie masz jeszcze przypisanej trasy/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Odśwież trasę' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Nie udało się/);
  expect(screen.queryByRole('button', { name: 'Rozpocznij trasę' })).not.toBeInTheDocument();
});
it('reports a rejected delivery without claiming success', async () => {
  vi.mocked(api.getTodayRoute).mockResolvedValue(courierFixture('IN_PROGRESS'));
  vi.mocked(api.completeCourierStop).mockRejectedValue(
    new AxiosError('conflict', undefined, undefined, undefined, { status: 409 } as never),
  );
  const user = mount();
  await user.click(await screen.findByRole('button', { name: 'Potwierdź dostarczenie' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Stan trasy lub zamówienia');
  expect(screen.queryByText(/Dostawa potwierdzona/)).not.toBeInTheDocument();
});
it('plans verified deliveries with the selected active courier and UTC departure', async () => {
  vi.mocked(api.getCouriers).mockResolvedValue([
    { id: courierId, firstName: 'Jan', lastName: 'Kurier' },
  ]);
  vi.mocked(api.getDailyDeliveries).mockResolvedValue(
    courierFixture().stops.map((stop, index) => ({
      ...stop,
      id: stop.deliveryId,
      status: 'SCHEDULED',
      geocodingStatus: index ? 'FAILED' : 'VERIFIED',
    })),
  );
  const planned = courierFixture();
  vi.mocked(api.generateCourierRoute).mockResolvedValue({
    ...planned,
    route: { ...planned.route, algorithm: 'NEAREST_NEIGHBOR_2OPT' },
  });
  const user = mount(true);
  await screen.findByText('Gotowe do przypisania: 1 dostaw.');
  expect(screen.getByText(/Adres wymaga weryfikacji/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Algorytm'), 'NEAREST_NEIGHBOR_2OPT');
  await user.click(screen.getByRole('button', { name: 'Wygeneruj trasę' }));
  await waitFor(() =>
    expect(api.generateCourierRoute).toHaveBeenCalledWith(
      {
        date: new Date().toISOString().slice(0, 10),
        courierId,
        departureTime: '06:00',
        algorithm: 'NEAREST_NEIGHBOR_2OPT',
      },
      expect.anything(),
    ),
  );
  expect(await screen.findByRole('heading', { name: 'Trasa zapisana' })).toBeInTheDocument();
  expect(
    screen.getByText('Najbliższy sąsiad z poprawą 2-opt', { selector: 'p' }),
  ).toBeInTheDocument();
});
