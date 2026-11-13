import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError } from 'axios';
import { AdvisorPage } from './AdvisorPage';
import * as api from '../api/advisor';
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'client-fixture' } }) }));
vi.mock('../api/advisor', async (original) => ({
  ...(await original<typeof import('../api/advisor')>()),
  getAiDisclosure: vi.fn(),
  getConversations: vi.fn(),
  createConversation: vi.fn(),
  getConversation: vi.fn(),
  sendAdvisorMessage: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const planId = '00000000-0000-4000-8000-000000000002';
const conversation = { id, mealPlanId: null, createdAt: '2026-11-13T06:00:00.000Z', revision: 0 };
const reply = {
  id: planId,
  role: 'ASSISTANT' as const,
  content: 'Białko pomaga w utrzymaniu mięśni. Ta odpowiedź nie zastępuje porady lekarskiej.',
  createdAt: '2026-11-13T06:01:00.000Z',
  ordinal: 1,
};
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getAiDisclosure).mockResolvedValue({
    version: 'v1',
    text: 'Wiadomości i kontekst trafią do Groq. Nie podawaj danych osobowych.',
  });
  vi.mocked(api.getConversations).mockResolvedValue([]);
  vi.mocked(api.createConversation).mockResolvedValue(conversation);
  vi.mocked(api.getConversation).mockResolvedValue({ ...conversation, messages: [] });
  vi.mocked(api.sendAdvisorMessage).mockResolvedValue(reply);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});
function mount(path = '/advisor') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter
        initialEntries={[path]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AdvisorPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
function httpError(status: number, code?: string) {
  return new AxiosError('rejected', undefined, undefined, undefined, {
    status,
    data: { error: { code } },
  } as never);
}
it('requires explicit acceptance before opening a conversation with a selected plan', async () => {
  const user = mount(`/advisor?mealPlanId=${planId}`);
  const start = await screen.findByRole('button', { name: 'Rozpocznij rozmowę' });
  expect(start).toBeDisabled();
  expect(screen.getByText(/Nie zastępują porady lekarskiej/)).toBeInTheDocument();
  expect(api.createConversation).not.toHaveBeenCalled();
  await user.click(await screen.findByRole('checkbox'));
  await user.click(start);
  await waitFor(() =>
    expect(api.createConversation).toHaveBeenCalledWith(
      { externalProcessingAccepted: true, mealPlanId: planId },
      expect.anything(),
    ),
  );
  expect(await screen.findByLabelText('Twoja wiadomość')).toBeInTheDocument();
  expect(api.sendAdvisorMessage).not.toHaveBeenCalled();
});
it('shows a waiting indicator immediately and displays only the stored user text and reply', async () => {
  let resolve!: (value: typeof reply) => void;
  vi.mocked(api.sendAdvisorMessage).mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const user = mount(`/advisor?conversation=${id}`);
  await user.click(await screen.findByRole('button', { name: 'Dlaczego mam jeść tyle białka?' }));
  await user.click(screen.getByRole('button', { name: 'Wyślij wiadomość' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Doradca przygotowuje odpowiedź');
  expect(screen.getByLabelText('Twoja wiadomość')).toBeDisabled();
  expect(screen.queryByText(reply.content)).not.toBeInTheDocument();
  vi.mocked(api.getConversation).mockResolvedValue({
    ...conversation,
    revision: 1,
    messages: [
      { ...reply, id, role: 'USER', content: 'Dlaczego mam jeść tyle białka?', ordinal: 0 },
      reply,
    ],
  });
  resolve(reply);
  expect(await screen.findByText(reply.content)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText('Twoja wiadomość')).toHaveValue(''));
  expect(screen.getByText('Ty')).toBeInTheDocument();
  expect(api.sendAdvisorMessage).toHaveBeenCalledTimes(1);
});
it.each([429, 503, 409])(
  'preserves the draft after %s and does not retry automatically',
  async (status) => {
    vi.mocked(api.sendAdvisorMessage).mockRejectedValue(httpError(status));
    const user = mount(`/advisor?conversation=${id}`);
    const input = await screen.findByLabelText('Twoja wiadomość');
    await waitFor(() => expect(input).toBeEnabled());
    await user.type(input, 'Dlaczego tyle białka?');
    await user.click(screen.getByRole('button', { name: 'Wyślij wiadomość' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      status === 429 ? '20 na godzinę' : status === 503 ? 'chwilowo niedostępny' : 'innej karcie',
    );
    expect(input).toHaveValue('Dlaczego tyle białka?');
    expect(api.sendAdvisorMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Jadłospis' })).toHaveAttribute('href', '/meal-plan');
  },
);
it('loads stored history and renders assistant content as plain text', async () => {
  vi.mocked(api.getConversations).mockResolvedValue([conversation]);
  vi.mocked(api.getConversation).mockResolvedValue({
    ...conversation,
    messages: [{ ...reply, content: '<script>alert("unsafe")</script>' }],
  });
  const user = mount();
  await user.click(await screen.findByRole('button', { name: /^Rozmowa / }));
  expect(await screen.findByText('<script>alert("unsafe")</script>')).toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
  expect(api.getConversation).toHaveBeenCalledWith(id, expect.any(AbortSignal));
});
it('keeps the UI usable when AI returns a missing-profile error', async () => {
  vi.mocked(api.sendAdvisorMessage).mockRejectedValue(httpError(422, 'NUTRITION_PROFILE_REQUIRED'));
  const user = mount(`/advisor?conversation=${id}`);
  await user.click(await screen.findByRole('button', { name: 'Dlaczego mam jeść tyle białka?' }));
  await user.click(screen.getByRole('button', { name: 'Wyślij wiadomość' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Uzupełnij profil żywieniowy');
  expect(screen.getByRole('link', { name: 'Profil żywieniowy' })).toHaveAttribute(
    'href',
    '/profile',
  );
});
it('rejects malformed conversation links and limits messages to 2000 characters', async () => {
  mount('/advisor?conversation=invalid');
  expect(await screen.findByRole('alert')).toHaveTextContent('Niepoprawny link');
  expect(api.getConversation).not.toHaveBeenCalled();
});
it('does not submit blank text and uses a 2000-character field limit', async () => {
  const user = mount(`/advisor?conversation=${id}`);
  const input = await screen.findByLabelText('Twoja wiadomość');
  expect(input).toHaveAttribute('maxlength', '2000');
  fireEvent.change(input, { target: { value: '   ' } });
  await user.click(screen.getByRole('button', { name: 'Wyślij wiadomość' }));
  expect(api.sendAdvisorMessage).not.toHaveBeenCalled();
});
