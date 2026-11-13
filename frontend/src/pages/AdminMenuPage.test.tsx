import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AdminMenuPage } from './AdminMenuPage';
import { AdminMenuImportPage } from './AdminMenuImportPage';
import * as api from '../api/admin-menu';
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin' } }) }));
vi.mock('../api/admin-menu', async (original) => ({
  ...(await original<typeof import('../api/admin-menu')>()),
  getAdminMeals: vi.fn(),
  getMenuDictionaries: vi.fn(),
  saveAdminMeal: vi.fn(),
  deleteAdminMeal: vi.fn(),
  previewMenuCsv: vi.fn(),
  importMenuCsv: vi.fn(),
}));
const meal: api.AdminMeal = {
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'testowa-owsianka',
  name: 'Testowa owsianka',
  description: 'Owsianka na mleku do testu formularza',
  category: 'BREAKFAST',
  pricePln: 1299,
  weightG: 250,
  calories: 200,
  proteinG: 25,
  carbsG: 25,
  fatG: 0,
  fiberG: 5,
  dietTags: ['VEGETARIAN'],
  allergens: [{ code: 'MILK', name: 'Mleko' }],
  ingredients: [{ code: 'milk', name: 'Mleko', amountG: 250 }],
  imageUrl: null,
  isAvailable: true,
  prepTimeMin: 15,
  source: 'Test',
  sourceUrl: null,
};
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getAdminMeals).mockResolvedValue({
    data: [meal],
    meta: { page: 1, total: 1, totalPages: 1 },
  });
  vi.mocked(api.getMenuDictionaries).mockResolvedValue({
    ingredients: [
      {
        code: 'milk',
        name: 'Mleko',
        caloriesPer100g: 80,
        proteinPer100g: 10,
        carbsPer100g: 10,
        fatPer100g: 0,
        fiberPer100g: 2,
      },
    ],
    allergens: [{ code: 'MILK', name: 'Mleko' }],
  });
  vi.mocked(api.saveAdminMeal).mockResolvedValue(meal);
  vi.mocked(api.deleteAdminMeal).mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});
function mount(importing = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        {importing ? <AdminMenuImportPage /> : <AdminMenuPage />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), invalidate };
}
it('edits ingredients, calculates nutrition, assigns allergens and refreshes the public menu', async () => {
  const { user, invalidate } = mount();
  await user.click(await screen.findByRole('button', { name: 'Edytuj Testowa owsianka' }));
  const amount = screen.getByLabelText('Gramatura 1 (g)');
  fireEvent.change(amount, { target: { value: '300' } });
  expect(screen.getByText(/300 g · 240 kcal/)).toBeInTheDocument();
  await user.click(screen.getByLabelText('Mleko', { selector: 'input' }));
  await user.click(screen.getByRole('button', { name: 'Zapisz posiłek' }));
  await waitFor(() =>
    expect(api.saveAdminMeal).toHaveBeenCalledWith(
      {
        id: meal.id,
        meal: expect.objectContaining({
          pricePln: 1299,
          weightG: 300,
          calories: 240,
          proteinG: 30,
          allergenCodes: [],
          ingredients: [{ code: 'milk', amountG: 300 }],
        }),
      },
      expect.anything(),
    ),
  );
  expect(await screen.findByText(/Posiłek zapisany/)).toBeInTheDocument();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['menu'] });
});
it('creates a meal with price in grosze and explicit ingredient selection', async () => {
  const { user } = mount();
  await screen.findByRole('button', { name: 'Edytuj Testowa owsianka' });
  await user.click(screen.getByRole('button', { name: 'Dodaj posiłek' }));
  await user.type(screen.getByLabelText('Nazwa'), 'Nowy obiad');
  await user.type(screen.getByLabelText('Slug (unikalny adres)'), 'nowy-obiad');
  await user.type(screen.getByLabelText('Opis'), 'Opis nowego obiadu do katalogu');
  await user.type(screen.getByLabelText('Cena (zł)'), '15.50');
  await user.selectOptions(screen.getByLabelText('Składnik 1'), 'milk');
  fireEvent.change(screen.getByLabelText('Gramatura 1 (g)'), { target: { value: '250' } });
  await user.click(screen.getByRole('button', { name: 'Zapisz posiłek' }));
  await waitFor(() =>
    expect(api.saveAdminMeal).toHaveBeenCalledWith(
      {
        id: undefined,
        meal: expect.objectContaining({
          slug: 'nowy-obiad',
          pricePln: 1550,
          calories: 200,
          ingredients: [{ code: 'milk', amountG: 250 }],
          isAvailable: true,
        }),
      },
      expect.anything(),
    ),
  );
});
it('rejects ingredient amounts that produce a meal below the calorie limit', async () => {
  const { user } = mount();
  await user.click(await screen.findByRole('button', { name: 'Edytuj Testowa owsianka' }));
  fireEvent.change(screen.getByLabelText('Gramatura 1 (g)'), { target: { value: '50' } });
  await user.click(screen.getByRole('button', { name: 'Zapisz posiłek' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('50–1500 kcal');
  expect(api.saveAdminMeal).not.toHaveBeenCalled();
});
it('requires confirmation before soft deleting a meal', async () => {
  const { user } = mount();
  await user.click(await screen.findByRole('button', { name: 'Wyłącz Testowa owsianka' }));
  expect(api.deleteAdminMeal).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Potwierdź wyłączenie' }));
  await waitFor(() => expect(api.deleteAdminMeal).toHaveBeenCalledWith(meal.id, expect.anything()));
  expect(await screen.findByText(/Posiłek wyłączony/)).toBeInTheDocument();
});
it('shows a readable list outage and no editable stale data', async () => {
  vi.mocked(api.getAdminMeals).mockRejectedValue(new Error('offline'));
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
it('previews CSV, reports bad rows, invalidates a changed preview and confirms the actual result', async () => {
  vi.mocked(api.previewMenuCsv).mockResolvedValue({
    total: 2,
    valid: 1,
    failed: 1,
    items: [{ row: 2, name: 'Nowy obiad', category: 'LUNCH', calories: 200, pricePln: 1550 }],
    errors: [{ row: 3, message: 'Nieznany kod składnika.' }],
  });
  vi.mocked(api.importMenuCsv).mockResolvedValue({
    total: 2,
    imported: 1,
    failed: 1,
    errors: [{ row: 3, message: 'Nieznany kod składnika.' }],
  });
  const { user, invalidate } = mount(true);
  const input = screen.getByLabelText('Treść CSV do sprawdzenia');
  fireEvent.change(input, { target: { value: 'csv-one' } });
  await user.click(screen.getByRole('button', { name: 'Sprawdź podgląd' }));
  expect(await screen.findByText(/Wiersz 3: Nieznany/)).toBeInTheDocument();
  expect(api.importMenuCsv).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'csv-two' } });
  expect(screen.queryByRole('button', { name: /Importuj poprawne/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Sprawdź podgląd' }));
  await user.click(await screen.findByRole('button', { name: 'Importuj poprawne wiersze (1)' }));
  await waitFor(() => expect(api.importMenuCsv).toHaveBeenCalledWith('csv-two', expect.anything()));
  expect(await screen.findByRole('status')).toHaveTextContent('Zapisano: 1. Błędne: 1.');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['menu'] });
  expect(screen.queryByRole('button', { name: /Importuj poprawne/ })).not.toBeInTheDocument();
});
