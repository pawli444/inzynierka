import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { MenuPage } from './MenuPage';
import { getRecipes, getMeal, getFavoriteMealIds, saveFavoriteMeal, type Meal } from '../api/meals';
import { getProfile } from '../api/profile';
import { loadWeekDraft } from '../lib/week-draft';
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'menu-test-user' } }) }));
vi.mock('../api/meals', async (original) => ({
  ...(await original<typeof import('../api/meals')>()),
  getRecipes: vi.fn(),
  getMeal: vi.fn(),
  getFavoriteMealIds: vi.fn(),
  saveFavoriteMeal: vi.fn(),
}));
vi.mock('../api/profile', () => ({ getProfile: vi.fn() }));
const meal: Meal = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Owsianka',
  description: 'Owsianka ze świeżymi owocami',
  category: 'BREAKFAST',
  pricePln: 1299,
  imageUrl: null,
  weightG: 300,
  calories: 400,
  proteinG: 20,
  carbsG: 50,
  fatG: 13,
  fiberG: 5,
  dietTags: ['VEGETARIAN'],
  ingredients: [{ code: 'milk', name: 'Mleko', amountG: 100 }],
  allergens: [{ code: 'MILK', name: 'Mleko' }],
};
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.mocked(getRecipes)
    .mockReset()
    .mockResolvedValue({
      data: [{ key: meal.id, portions: [meal] }],
      meta: { page: 1, total: 300, totalPages: 25 },
    });
  vi.mocked(getMeal).mockReset().mockResolvedValue(meal);
  vi.mocked(getFavoriteMealIds).mockReset().mockResolvedValue([]);
  vi.mocked(saveFavoriteMeal).mockReset();
  vi.mocked(getProfile).mockReset().mockResolvedValue(null);
  Object.defineProperty(globalThis.HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(globalThis.HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  for (const client of clients.splice(0)) client.clear();
});
function Location() {
  const location = useLocation();
  return <output aria-label="Adres strony">{location.search}</output>;
}
function mount(path = '/menu') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <MenuPage />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('saves and removes an account favorite', async () => {
  vi.mocked(saveFavoriteMeal).mockResolvedValueOnce([meal.id]).mockResolvedValueOnce([]);
  const user = mount();
  const heart = await screen.findByRole('button', { name: 'Owsianka, ulubione' });
  await waitFor(() => expect(heart).toBeEnabled());
  await user.click(heart);
  await waitFor(() => expect(heart).toHaveAttribute('aria-pressed', 'true'));
  expect(saveFavoriteMeal).toHaveBeenCalledWith(
    { mealId: meal.id, favorite: true },
    expect.anything(),
  );
  await user.click(screen.getByRole('button', { name: 'Ulubione (1)' }));
  await user.click(screen.getByRole('button', { name: 'Owsianka, ulubione' }));
  expect(await screen.findByText(/Zapisz pierwsze danie/)).toBeInTheDocument();
});
it('restores combined filters from the URL and resets pagination when a filter changes', async () => {
  const user = mount(
    '/menu?category=BREAKFAST&maxCalories=500&minProtein=10&maxPrice=1500&dietTags=VEGETARIAN&page=2',
  );
  await screen.findByRole('heading', { name: 'Owsianka' });
  expect(getRecipes).toHaveBeenCalledWith(
    {
      category: 'BREAKFAST',
      maxCalories: 500,
      minProtein: 10,
      maxPrice: 1500,
      dietTags: 'VEGETARIAN',
      page: 2,
    },
    expect.any(AbortSignal),
  );
  expect(screen.getByLabelText('Maksymalna cena (zł)')).toHaveValue(15);
  await user.selectOptions(screen.getByLabelText('Kategoria'), 'LUNCH');
  await waitFor(() =>
    expect(screen.getByLabelText('Adres strony')).toHaveTextContent('category=LUNCH'),
  );
  expect(screen.getByLabelText('Adres strony').textContent).not.toContain('page=2');
  expect(screen.getByLabelText('Adres strony')).toHaveTextContent('dietTags=VEGETARIAN');
});
it('debounces text search and sends it alongside the other active filters', async () => {
  const user = mount('/menu?category=BREAKFAST&page=2');
  await screen.findByRole('heading', { name: 'Owsianka' });
  await user.type(screen.getByLabelText('Szukaj posiłku lub składnika'), 'owsianka');
  expect(screen.getByLabelText('Adres strony').textContent).not.toContain('q=');
  await waitFor(() =>
    expect(getRecipes).toHaveBeenLastCalledWith(
      { category: 'BREAKFAST', q: 'owsianka', page: 1 },
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByLabelText('Adres strony')).toHaveTextContent('q=owsianka');
});
it('waits for two characters, keeps the last search while typing and rejects long URL queries', async () => {
  const user = mount('/menu?category=BREAKFAST&q=mleko');
  await screen.findByRole('heading', { name: 'Owsianka' });
  const input = screen.getByLabelText('Szukaj posiłku lub składnika');
  expect(input).toHaveValue('mleko');
  await user.clear(input);
  await user.type(input, 'o');
  expect(input).toHaveAccessibleDescription('Wpisz co najmniej 2 znaki.');
  expect(input).toHaveAttribute('maxlength', '100');
  expect(screen.getByLabelText('Adres strony')).toHaveTextContent('q=mleko');
  await user.type(input, 'ws');
  await waitFor(() =>
    expect(getRecipes).toHaveBeenLastCalledWith(
      { category: 'BREAKFAST', q: 'ows', page: 1 },
      expect.any(AbortSignal),
    ),
  );
  expect(vi.mocked(getRecipes).mock.calls).toHaveLength(2);
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(getRecipes).mockClear();
  mount(`/menu?q=${'a'.repeat(101)}`);
  expect(screen.getByRole('alert')).toHaveTextContent('nieprawidłowe filtry');
  expect(getRecipes).not.toHaveBeenCalled();
});
it('warns about profile allergens and shows a complete accessible detail dialog', async () => {
  vi.mocked(getProfile).mockResolvedValue({
    sex: 'FEMALE',
    birthDate: '1990-01-01',
    heightCm: 170,
    weightKg: 70,
    activityLevel: 'SEDENTARY',
    goal: 'MAINTENANCE',
    weeklyBudgetPln: 70000,
    mealsPerDay: 5,
    bmr: 1500,
    tdee: 1800,
    targetCalories: 1800,
    targetProteinG: 110,
    targetCarbsG: 200,
    targetFatG: 60,
    restrictions: [{ type: 'ALLERGEN', value: 'MILK' }],
  });
  const user = mount();
  await screen.findByText('Alergeny z Twojego profilu: Mleko.');
  await user.click(screen.getByRole('button', { name: 'Szczegóły: Owsianka' }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog).toHaveAccessibleName('Owsianka'));
  expect(screen.getByRole('heading', { name: 'Składniki' })).toBeVisible();
  expect(screen.getByText('Mleko - 100 g')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Zamknij szczegóły posiłku' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
it('closes meal details from the backdrop and restores focus to the opener', async () => {
  const user = mount();
  const opener = await screen.findByRole('button', { name: 'Szczegóły: Owsianka' });
  await user.click(opener);
  const dialog = await screen.findByRole('dialog');
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 500, 400));
  await user.pointer({
    keys: '[MouseLeft]',
    target: dialog,
    coords: { clientX: 150, clientY: 150 },
  });
  expect(dialog).toBeVisible();
  await user.pointer({ keys: '[MouseLeft]', target: dialog, coords: { clientX: 15, clientY: 15 } });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
  expect(screen.getByLabelText('Adres strony')).not.toHaveTextContent('meal=');
});

it('paginates, supports empty results and rejects invalid URL filters before requesting meals', async () => {
  const user = mount();
  await screen.findByRole('heading', { name: 'Owsianka' });
  await user.click(screen.getByRole('button', { name: 'Następna' }));
  await waitFor(() =>
    expect(getRecipes).toHaveBeenLastCalledWith({ page: 2 }, expect.any(AbortSignal)),
  );
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  for (const client of clients.splice(0)) client.clear();
  vi.mocked(getRecipes).mockClear();
  mount('/menu?maxCalories=invalid');
  expect(screen.getByRole('alert')).toHaveTextContent('nieprawidłowe filtry');
  expect(getRecipes).not.toHaveBeenCalled();
  vi.mocked(getRecipes).mockResolvedValue({ data: [], meta: { page: 1, total: 0, totalPages: 0 } });
  await user.click(screen.getByRole('button', { name: 'Wyczyść filtry' }));
  expect(await screen.findByText(/Nie znaleźliśmy posiłków/)).toBeVisible();
});
it('shows loading placeholders and reports profile and catalog failures without hiding them', async () => {
  vi.mocked(getRecipes).mockImplementation(() => new Promise(() => {}));
  mount();
  expect(screen.getByRole('status', { name: 'Wczytuję menu' })).toBeVisible();
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  for (const client of clients.splice(0)) client.clear();
  vi.mocked(getRecipes).mockRejectedValue(new Error('offline'));
  vi.mocked(getProfile).mockRejectedValue(new Error('offline'));
  mount();
  await screen.findByRole('button', { name: 'Ponów wczytywanie menu' });
  expect(screen.getByRole('button', { name: 'Ponów sprawdzenie profilu' })).toBeVisible();
  fireEvent.change(screen.getByLabelText('Maksymalna cena (zł)'), { target: { value: '17.50' } });
  await waitFor(() =>
    expect(getRecipes).toHaveBeenLastCalledWith(
      { maxPrice: 1750, page: 1 },
      expect.any(AbortSignal),
    ),
  );
});

it('adds a dish from the menu card to a selected day and preserves the filter', async () => {
  const user = mount('/menu?category=BREAKFAST');
  await user.click(await screen.findByRole('button', { name: 'Dodaj do tygodnia: Owsianka' }));
  const dialog = await screen.findByRole('dialog', { name: 'Dodaj do tygodnia' });
  const macros = within(dialog).getByLabelText('Wartości odżywcze porcji');
  expect(macros).toHaveTextContent('Białko20 g');
  expect(macros).toHaveTextContent('Węglowodany50 g');
  expect(macros).toHaveTextContent('Tłuszcze13 g');
  await user.selectOptions(
    await within(dialog).findByRole('combobox', { name: 'Dzień dostawy' }),
    '3',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Dodaj do tygodnia' }));
  expect(await screen.findByText(/Dodano Owsianka/)).toBeVisible();
  expect(screen.getByLabelText('Adres strony')).toHaveTextContent('?category=BREAKFAST');
  const draft = loadWeekDraft('menu-test-user');
  expect(draft.days[3].BREAKFAST?.id).toBe(meal.id);
  expect(draft.days[0].BREAKFAST).toBeUndefined();
  expect(screen.getByRole('link', { name: 'Przejdź do zamawiania' })).toHaveAttribute(
    'href',
    '/meal-plan/manual',
  );
});

it('uses the chosen portion for nutrition, details and the manual week', async () => {
  const classic = { ...meal, name: 'Owsianka - klasyczna', portionLabel: 'klasyczna' };
  const small = {
    ...meal,
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Owsianka - lekka',
    portionLabel: 'lekka',
    weightG: 170,
    calories: 210,
    proteinG: 10,
    pricePln: 899,
    allergens: [],
  };
  vi.mocked(getRecipes).mockResolvedValue({
    data: [{ key: 'BREAKFAST:oats', portions: [small, classic] }],
    meta: { page: 1, total: 1, totalPages: 1 },
  });
  vi.mocked(getMeal).mockResolvedValue(small);
  const user = mount();
  const portions = await screen.findByRole('combobox', { name: 'Porcja: Owsianka' });
  expect(portions).toHaveValue(classic.id);
  await user.selectOptions(portions, small.id);
  const card = within(screen.getByRole('article'));
  expect(card.getByLabelText('Wartości odżywcze porcji')).toHaveTextContent('Białko10 g');
  expect(card.getByText('Brak zadeklarowanych', { exact: false })).toBeVisible();
  await user.click(card.getByRole('button', { name: 'Szczegóły: Owsianka - lekka' }));
  expect(screen.getByLabelText('Adres strony')).toHaveTextContent(small.id);
  await user.keyboard('{Escape}');
  await user.click(card.getByRole('button', { name: 'Dodaj do tygodnia: Owsianka - lekka' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Dodaj do tygodnia' }));
  await user.selectOptions(await dialog.findByRole('combobox'), '2');
  await user.click(dialog.getByRole('button', { name: 'Dodaj do tygodnia' }));
  expect(loadWeekDraft('menu-test-user').days[2].BREAKFAST).toMatchObject({
    id: small.id,
    calories: 210,
    pricePln: 899,
  });
});
