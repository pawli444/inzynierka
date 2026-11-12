import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { MealPlanPage } from './MealPlanPage';
import { getPlanBundle, generateMealPlan, acceptMealPlan } from '../api/meal-plans';
import { mealPlanFixture } from '../test/meal-plan-fixture';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'meal-plan-test-owner' } }),
}));
vi.mock('../api/meal-plans', async (original) => ({
  ...(await original<typeof import('../api/meal-plans')>()),
  getPlanBundle: vi.fn(),
  generateMealPlan: vi.fn(),
  acceptMealPlan: vi.fn(),
}));
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.mocked(getPlanBundle).mockReset().mockResolvedValue(mealPlanFixture());
  vi.mocked(generateMealPlan).mockReset().mockResolvedValue(mealPlanFixture().plan);
  vi.mocked(acceptMealPlan).mockReset();
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function mount(path = '/meal-plan') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <MealPlanPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('generates a week, shows all 35 slots and requires acceptance before checkout', async () => {
  const user = mount();
  fireEvent.change(screen.getByLabelText('Pierwszy dzień planu'), {
    target: { value: '2030-01-15' },
  });
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  await screen.findByRole('button', { name: 'Akceptuję jadłospis' });
  expect(generateMealPlan).toHaveBeenCalledWith('2030-01-15', expect.anything());
  expect(screen.getAllByRole('article')).toHaveLength(7);
  expect(screen.getAllByRole('meter')).toHaveLength(28);
  expect(screen.getByRole('heading', { name: 'Posiłek 7-5' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Przejdź do zamówienia' })).not.toBeInTheDocument();
  const accepted = mealPlanFixture();
  accepted.plan.status = 'ACCEPTED';
  vi.mocked(acceptMealPlan).mockImplementation(async () => {
    vi.mocked(getPlanBundle).mockResolvedValue(accepted);
    return accepted.plan;
  });
  await user.click(screen.getByRole('button', { name: 'Akceptuję jadłospis' }));
  expect(await screen.findByRole('link', { name: 'Przejdź do zamówienia' })).toHaveAttribute(
    'href',
    `/checkout?mealPlanId=${accepted.plan.id}`,
  );
  expect(acceptMealPlan).toHaveBeenCalledWith(accepted.plan.id, expect.anything());
});
it('blocks invalid dates and shows a loading state while generating', async () => {
  const user = mount();
  fireEvent.change(screen.getByLabelText('Pierwszy dzień planu'), {
    target: { value: '2000-01-01' },
  });
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('48 godzin');
  expect(generateMealPlan).not.toHaveBeenCalled();
  vi.mocked(generateMealPlan).mockImplementation(() => new Promise(() => {}));
  fireEvent.change(screen.getByLabelText('Pierwszy dzień planu'), {
    target: { value: '2030-01-15' },
  });
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  expect(screen.getByRole('button', { name: 'Układam jadłospis…' })).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('Dobieram i sprawdzam');
});
it.each([
  [422, 'Nie udało się dobrać posiłków'],
  [504, 'Obliczenia trwały zbyt długo'],
])('explains generation failure %i and never offers checkout', async (status, text) => {
  const error = new AxiosError('generation failed');
  error.response = { status, data: { error: { code: 'FAILED' } } } as AxiosError['response'];
  vi.mocked(generateMealPlan).mockRejectedValue(error);
  const user = mount();
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
  expect(screen.queryByRole('link', { name: 'Przejdź do zamówienia' })).not.toBeInTheDocument();
});
it('blocks presentation and acceptance when stored-plan verification fails', async () => {
  vi.mocked(getPlanBundle).mockRejectedValue(new Error('invalid C1-C9'));
  mount(`/meal-plan?id=${mealPlanFixture().plan.id}`);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nie udało się potwierdzić poprawności',
  );
  expect(screen.queryByRole('button', { name: 'Akceptuję jadłospis' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Przejdź do zamówienia' })).not.toBeInTheDocument();
});
it('does not treat a stale-plan acceptance failure as success', async () => {
  const error = new AxiosError('stale');
  error.response = {
    status: 409,
    data: { error: { code: 'PLAN_STALE' } },
  } as AxiosError['response'];
  vi.mocked(acceptMealPlan).mockRejectedValue(error);
  const user = mount(`/meal-plan?id=${mealPlanFixture().plan.id}`);
  await screen.findByRole('button', { name: 'Akceptuję jadłospis' });
  await user.click(screen.getByRole('button', { name: 'Akceptuję jadłospis' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Wygeneruj nowy plan'));
  expect(screen.queryByRole('link', { name: 'Przejdź do zamówienia' })).not.toBeInTheDocument();
});
