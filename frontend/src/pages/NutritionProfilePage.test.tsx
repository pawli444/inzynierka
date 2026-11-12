import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { calculateNutrition } from '@nutriplan/contracts';
import { NutritionProfilePage } from './NutritionProfilePage';
import {
  getProfile,
  getProfileConfig,
  saveProfile,
  saveRestrictions,
  type NutritionProfile,
} from '../api/profile';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'profile-test-owner' } }),
}));
vi.mock('../api/profile', async (original) => ({
  ...(await original<typeof import('../api/profile')>()),
  getProfile: vi.fn(),
  getProfileConfig: vi.fn(),
  saveProfile: vi.fn(),
  saveRestrictions: vi.fn(),
}));
const clients: QueryClient[] = [];
const profile: NutritionProfile = {
  sex: 'FEMALE',
  birthDate: '1990-06-15T00:00:00.000Z',
  heightCm: 170,
  weightKg: 70,
  activityLevel: 'SEDENTARY',
  goal: 'MAINTENANCE',
  weeklyBudgetPln: 70000,
  mealsPerDay: 5,
  ...calculateNutrition({
    sex: 'FEMALE',
    heightCm: 170,
    weightKg: 70,
    age: 35,
    activityLevel: 'SEDENTARY',
    goal: 'MAINTENANCE',
  }),
  restrictions: [{ type: 'DISLIKED_INGREDIENT', value: 'cebula' }],
};
beforeEach(() => {
  vi.mocked(getProfile).mockReset().mockResolvedValue(null);
  vi.mocked(getProfileConfig).mockReset().mockResolvedValue({ bmrFormula: 'MIFFLIN_ST_JEOR' });
  vi.mocked(saveProfile).mockReset().mockResolvedValue(profile);
  vi.mocked(saveRestrictions).mockReset().mockResolvedValue(profile);
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
async function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <NutritionProfilePage />
    </QueryClientProvider>,
  );
  await screen.findByLabelText('Data urodzenia');
  return userEvent.setup();
}
async function lastStep(user: ReturnType<typeof userEvent.setup>) {
  fireEvent.change(screen.getByLabelText('Data urodzenia'), { target: { value: '1990-06-15' } });
  for (let i = 0; i < 3; i++) await user.click(screen.getByRole('button', { name: 'Dalej' }));
  await screen.findByRole('button', { name: 'Zapisz profil' });
}

it('validates adult age per step, previews live targets and keeps values when moving back', async () => {
  const user = await mount();
  await user.click(screen.getByRole('button', { name: 'Dalej' }));
  expect(await screen.findByText('Podaj poprawną datę urodzenia.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Data urodzenia'), { target: { value: '2020-01-01' } });
  await user.click(screen.getByRole('button', { name: 'Dalej' }));
  expect(
    await screen.findByText('Profil jest dostępny dla osób w wieku 18–120 lat.'),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText('Data urodzenia'), { target: { value: '1990-06-15' } });
  const before = screen.getByLabelText('Cel kaloryczny').textContent;
  fireEvent.change(screen.getByLabelText('Waga (kg)'), { target: { value: '90' } });
  expect(screen.getByLabelText('Cel kaloryczny').textContent).not.toBe(before);
  await user.click(screen.getByRole('button', { name: 'Dalej' }));
  await user.selectOptions(screen.getByLabelText('Twoja aktywność'), 'ACTIVE');
  await user.click(screen.getByRole('button', { name: 'Wstecz' }));
  expect(screen.getByLabelText('Waga (kg)')).toHaveValue(90);
  expect(saveProfile).not.toHaveBeenCalled();
});

it('completes the wizard and submits selected allergens and diets with the default budget', async () => {
  const user = await mount();
  await lastStep(user);
  await user.click(screen.getByLabelText('Mleko'));
  await user.click(screen.getByLabelText('Wegetariańska'));
  await user.click(screen.getByRole('button', { name: 'Zapisz profil' }));
  await screen.findByText('Zapisano profil i restrykcje. Cele zostały potwierdzone przez serwer.');
  expect(saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ budget: 700, allergens: ['MILK'], diets: ['VEGETARIAN'] }),
    false,
  );
  expect(saveRestrictions).toHaveBeenCalledWith(
    expect.objectContaining({ allergens: ['MILK'], diets: ['VEGETARIAN'] }),
    [],
  );
});

it('loads an existing profile, highlights changes and preserves disliked ingredient codes', async () => {
  vi.mocked(getProfile).mockResolvedValue({
    ...profile,
    restrictions: [...profile.restrictions, { type: 'ALLERGEN', value: 'EGGS' }],
  });
  const user = await mount();
  expect(screen.getByLabelText('Waga (kg)')).toHaveValue(70);
  fireEvent.change(screen.getByLabelText('Waga (kg)'), { target: { value: '85' } });
  expect(screen.getByLabelText('Cel kaloryczny').parentElement).toHaveClass('target-changed');
  await lastStep(user);
  expect(screen.getByLabelText('Jaja')).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Zapisz profil' }));
  await waitFor(() => expect(saveRestrictions).toHaveBeenCalled());
  expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({ weightKg: 85 }), true);
  expect(saveRestrictions).toHaveBeenCalledWith(
    expect.anything(),
    expect.arrayContaining([{ type: 'DISLIKED_INGREDIENT', value: 'cebula' }]),
  );
});

it('retries a partially completed save using PATCH and retains selected restrictions', async () => {
  vi.mocked(saveRestrictions)
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValue(profile);
  const user = await mount();
  await lastStep(user);
  await user.click(screen.getByLabelText('Mleko'));
  await user.click(screen.getByRole('button', { name: 'Zapisz profil' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Dane podstawowe zapisano');
  expect(screen.getByLabelText('Mleko')).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Zapisz profil' }));
  await screen.findByText('Zapisano profil i restrykcje. Cele zostały potwierdzone przez serwer.');
  expect(vi.mocked(saveProfile).mock.calls.map((call) => call[1])).toEqual([false, true]);
});

it('puts backend validation errors beside their fields and returns to that step', async () => {
  const error = new AxiosError('invalid');
  error.response = {
    status: 400,
    data: { error: { details: [{ field: 'heightCm', message: 'Invalid value' }] } },
  } as AxiosError['response'];
  vi.mocked(saveProfile).mockRejectedValue(error);
  const user = await mount();
  await lastStep(user);
  await user.click(screen.getByRole('button', { name: 'Zapisz profil' }));
  await screen.findByLabelText('Wzrost (cm)');
  expect(screen.getByLabelText('Wzrost (cm)')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByText('Sprawdź wartość tego pola.')).toBeVisible();
  expect(saveRestrictions).not.toHaveBeenCalled();
});
