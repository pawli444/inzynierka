import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { MealPlanPage } from './MealPlanPage';
import {
  getPlanBundle,
  generateMealPlan,
  acceptMealPlan,
  getMealAlternatives,
  swapDraftMeal,
  undoDraftEdit,
  reoptimizeDraft,
} from '../api/meal-plans';
import { mealPlanFixture } from '../test/meal-plan-fixture';
import { getMeal, type Meal } from '../api/meals';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'meal-plan-test-owner' } }),
}));
vi.mock('../api/meal-plans', async (original) => ({
  ...(await original<typeof import('../api/meal-plans')>()),
  getPlanBundle: vi.fn(),
  generateMealPlan: vi.fn(),
  acceptMealPlan: vi.fn(),
  getMealAlternatives: vi.fn(),
  swapDraftMeal: vi.fn(),
  undoDraftEdit: vi.fn(),
  reoptimizeDraft: vi.fn(),
}));
vi.mock('../api/meals', async (original) => ({
  ...(await original<typeof import('../api/meals')>()),
  getMeal: vi.fn(),
}));
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.mocked(getPlanBundle).mockReset().mockResolvedValue(mealPlanFixture());
  vi.mocked(generateMealPlan).mockReset().mockResolvedValue(mealPlanFixture().plan);
  vi.mocked(acceptMealPlan).mockReset();
  vi.mocked(getMealAlternatives).mockReset();
  vi.mocked(swapDraftMeal).mockReset();
  vi.mocked(undoDraftEdit).mockReset();
  vi.mocked(reoptimizeDraft).mockReset();
  vi.mocked(getMeal).mockReset();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function CheckoutLocation() {
  const location = useLocation();
  return <h1>Wybrany plan {new URLSearchParams(location.search).get('mealPlanId')}</h1>;
}
function mount(path = '/meal-plan') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/meal-plan" element={<MealPlanPage />} />
          <Route path="/checkout" element={<CheckoutLocation />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
it('preselects the chosen lunch for the active draft day even outside the suggested alternatives', async () => {
  const lunch: Meal = {
    id: '00000000-0000-4000-8000-000000000075',
    name: 'Ryż z warzywami',
    category: 'LUNCH',
    description: 'Ryż i warzywa',
    imageUrl: null,
    calories: 400,
    pricePln: 1000,
    weightG: 350,
    proteinG: 25,
    carbsG: 50,
    fatG: 11,
    fiberG: null,
    dietTags: [],
    allergens: [],
    ingredients: [],
  };
  vi.mocked(getMeal).mockResolvedValue(lunch);
  vi.mocked(getMealAlternatives).mockResolvedValue([]);
  vi.mocked(swapDraftMeal).mockRejectedValue(new Error('No feasible replacement'));
  const { plan } = mealPlanFixture();
  const user = mount(`/meal-plan?id=${plan.id}&pick=${lunch.id}`);
  await user.click(await screen.findByRole('button', { name: 'Podmień na Ryż z warzywami' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByLabelText('Alternatywa według dopasowania')).toHaveValue(lunch.id);
  await user.click(dialog.getByRole('button', { name: 'Pokaż wpływ zmiany' }));
  expect(swapDraftMeal).toHaveBeenCalledWith(
    plan.id,
    plan.days[0].items.find((item) => item.slot === 'LUNCH')!.id,
    expect.objectContaining({ mealId: lunch.id, preview: true }),
  );
  expect(await dialog.findByRole('alert')).toBeVisible();
});
it('generates a week, switches the visible day and requires acceptance before checkout', async () => {
  const user = mount();
  fireEvent.change(screen.getByLabelText('Pierwszy dzień planu'), {
    target: { value: '2030-01-15' },
  });
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  await screen.findByRole('button', { name: 'Zamów ten tydzień' });
  expect(generateMealPlan).toHaveBeenCalledWith('2030-01-15');
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getAllByRole('meter')).toHaveLength(4);
  const days = within(screen.getByRole('navigation', { name: 'Dni tygodnia' }));
  expect(days.getAllByRole('button')).toHaveLength(7);
  await user.click(days.getAllByRole('button')[6]!);
  expect(screen.getByRole('heading', { name: 'Posiłek 7-5' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Zamów ten tydzień' })).not.toBeInTheDocument();
  const accepted = mealPlanFixture();
  accepted.plan.status = 'ACCEPTED';
  vi.mocked(acceptMealPlan).mockImplementation(async () => {
    vi.mocked(getPlanBundle).mockResolvedValue(accepted);
    return accepted.plan;
  });
  await user.click(screen.getByRole('button', { name: 'Zamów ten tydzień' }));
  expect(
    await screen.findByRole('heading', { name: `Wybrany plan ${accepted.plan.id}` }),
  ).toBeVisible();
  expect(acceptMealPlan).toHaveBeenCalledWith(accepted.plan.id, expect.anything());
  expect(screen.queryByRole('button', { name: 'Podmień Posiłek 1-1' })).not.toBeInTheDocument();
});

it('retains the first week when the second fails and retries only the missing week', async () => {
  const first = mealPlanFixture();
  const second = mealPlanFixture();
  second.plan.id = '00000000-0000-4000-8000-000000000020';
  second.plan.weekStart = '2030-01-22T00:00:00.000Z';
  second.plan.days = second.plan.days.map((day) => ({
    ...day,
    date: new Date(Date.parse(day.date) + 7 * 86400000).toISOString(),
  }));
  vi.mocked(getPlanBundle).mockImplementation(async (id) =>
    id === first.plan.id ? first : second,
  );
  vi.mocked(generateMealPlan)
    .mockResolvedValueOnce(first.plan)
    .mockRejectedValueOnce(new Error('Temporary failure'))
    .mockResolvedValueOnce(second.plan);
  const user = mount();
  await user.click(screen.getByRole('radio', { name: /2 tygodnie/ }));
  fireEvent.change(screen.getByLabelText('Pierwszy dzień planu'), {
    target: { value: '2030-01-15' },
  });
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  await user.click(await screen.findByRole('button', { name: 'Wygeneruj brakujące tygodnie' }));
  const weekTwo = await screen.findByRole('link', { name: /Tydzień 2/ });
  await user.click(weekTwo);
  expect(screen.getByRole('link', { name: /Tydzień 2/ })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByRole('button', { name: 'Zamów ten tydzień' })).toBeVisible();
  expect(vi.mocked(generateMealPlan).mock.calls).toEqual([
    ['2030-01-15'],
    ['2030-01-22'],
    ['2030-01-22'],
  ]);
});
it('previews and saves a meal swap, keeps a locked meal, and restores the visible day on undo', async () => {
  const source = mealPlanFixture();
  const id = source.plan.id;
  const [original, locked] = source.plan.days[0].items;
  const candidate = {
    id: '00000000-0000-4000-8000-000000000500',
    name: 'Nowy posiłek',
    pricePln: 1300,
    calories: 425,
    proteinG: 25,
    carbsG: 50,
    fatG: 11,
  };
  const saved = structuredClone(source.plan);
  saved.editRevision = 1;
  saved.totalCostPln += 300;
  saved.days[0].calories += 25;
  saved.days[0].items[0] = {
    ...original,
    mealId: candidate.id,
    mealName: candidate.name,
    pricePln: candidate.pricePln,
    calories: candidate.calories,
  };
  saved.days[0].items[1].isLocked = true;
  const before = {
    objectiveValue: 0.3,
    days: source.explanation.days,
    totalCostPln: source.plan.totalCostPln,
  };
  const after = {
    ...before,
    totalCostPln: saved.totalCostPln,
    days: before.days.map((entry) =>
      entry.day === 1 ? { ...entry, costPln: 5300, calories: saved.days[0].calories } : entry,
    ),
  };
  const changes = [{ day: 1, slot: original.slot, from: original.mealName, to: candidate.name }];
  let finishSave!: (edit: Awaited<ReturnType<typeof swapDraftMeal>>) => void;
  const pendingSave = new Promise<Awaited<ReturnType<typeof swapDraftMeal>>>((resolve) => {
    finishSave = resolve;
  });
  vi.mocked(getMealAlternatives).mockResolvedValue([candidate]);
  vi.mocked(swapDraftMeal)
    .mockResolvedValueOnce({
      plan: null,
      canUndo: false,
      comparison: { before, after },
      changes,
      previewFingerprint: 'f'.repeat(64),
    })
    .mockReturnValueOnce(pendingSave);
  vi.mocked(undoDraftEdit).mockResolvedValue({
    plan: { ...source.plan, editRevision: 2 },
    canUndo: false,
    comparison: { before: after, after: before },
    changes: [],
  });
  const user = mount(`/meal-plan?id=${id}`);
  await user.click(
    await screen.findByRole('button', { name: `Blokada pozycji ${locked.mealName}` }),
  );
  expect(screen.getByRole('button', { name: `Podmień ${locked.mealName}` })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: `Podmień ${original.mealName}` }));
  const modal = await screen.findByRole('dialog');
  vi.spyOn(modal, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 500, 400));
  const dialog = within(modal);
  await user.selectOptions(
    await dialog.findByLabelText('Alternatywa według dopasowania'),
    candidate.id,
  );
  await user.click(dialog.getByRole('button', { name: 'Pokaż wpływ zmiany' }));
  expect(await dialog.findByRole('table')).toHaveTextContent('53,00');
  expect(screen.getByRole('heading', { name: original.mealName })).toBeVisible();
  expect(swapDraftMeal).toHaveBeenCalledWith(id, original.id, {
    expectedRevision: 0,
    mealId: candidate.id,
    lockedItemIds: [locked.id],
    preview: true,
  });
  await user.click(dialog.getByRole('button', { name: 'Zastosuj podmianę' }));
  expect(dialog.getByRole('button', { name: 'Zamknij' })).toBeDisabled();
  await user.pointer({ keys: '[MouseLeft]', target: modal, coords: { clientX: 15, clientY: 15 } });
  fireEvent(modal, new Event('cancel', { cancelable: true }));
  expect(modal).toBeVisible();
  finishSave({ plan: saved, canUndo: true, comparison: { before, after }, changes });
  expect(await screen.findByRole('heading', { name: candidate.name })).toBeVisible();
  expect(swapDraftMeal).toHaveBeenLastCalledWith(id, original.id, {
    expectedRevision: 0,
    mealId: candidate.id,
    lockedItemIds: [locked.id],
    expectedPreview: 'f'.repeat(64),
  });
  expect(
    screen.getByRole('button', { name: `Blokada pozycji ${locked.mealName}` }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('meter', { name: 'Kalorie: 2025 / 2000 kcal' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cofnij ostatnią zmianę' }));
  expect(await screen.findByRole('heading', { name: original.mealName })).toBeVisible();
  expect(
    within(screen.getAllByRole('article')[0]).getByRole('meter', {
      name: 'Kalorie: 2000 / 2000 kcal',
    }),
  ).toBeVisible();
  expect(undoDraftEdit).toHaveBeenCalledWith(id, 1);
  expect(getPlanBundle).toHaveBeenCalledTimes(1);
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
  expect(screen.queryByRole('link', { name: 'Zamów ten tydzień' })).not.toBeInTheDocument();
});
it('blocks presentation and acceptance when stored-plan verification fails', async () => {
  vi.mocked(getPlanBundle).mockRejectedValue(new Error('invalid C1-C9'));
  mount(`/meal-plan?id=${mealPlanFixture().plan.id}`);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nie udało się potwierdzić poprawności',
  );
  expect(screen.queryByRole('button', { name: 'Zamów ten tydzień' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Zamów ten tydzień' })).not.toBeInTheDocument();
});
it('does not treat a stale-plan acceptance failure as success', async () => {
  const error = new AxiosError('stale');
  error.response = {
    status: 409,
    data: { error: { code: 'PLAN_STALE' } },
  } as AxiosError['response'];
  vi.mocked(acceptMealPlan).mockRejectedValue(error);
  const user = mount(`/meal-plan?id=${mealPlanFixture().plan.id}`);
  await screen.findByRole('button', { name: 'Zamów ten tydzień' });
  await user.click(screen.getByRole('button', { name: 'Zamów ten tydzień' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Wygeneruj nowy plan'));
  expect(screen.queryByRole('link', { name: 'Zamów ten tydzień' })).not.toBeInTheDocument();
});

it.each([
  [
    'INSUFFICIENT_MEALS',
    { minimumPerCategory: 4, categories: [{ category: 'LUNCH', available: 3 }] },
    'Obiad: 3 z 4',
  ],
  ['BUDGET_TOO_LOW', { weeklyBudgetPln: 20000, minimumBudgetPln: 32145 }, '321,45'],
  ['CALORIE_TARGET_UNREACHABLE', {}, 'zakresem energii'],
  ['PLAN_STALE', {}, 'sprawdź aktualne porcje'],
  ['OPTIMIZER_TIMEOUT', {}, 'z tym samym wyborem'],
])('shows the actionable reason %s returned by the service', async (code, details, expected) => {
  const error = new AxiosError('generation failed');
  error.response = {
    status: code === 'PLAN_STALE' ? 409 : code === 'OPTIMIZER_TIMEOUT' ? 504 : 422,
    data: { error: { code, details } },
  } as AxiosError['response'];
  vi.mocked(generateMealPlan).mockRejectedValue(error);
  const user = mount();
  await user.click(screen.getByRole('button', { name: 'Generuj nowy plan' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(String(expected));
});
