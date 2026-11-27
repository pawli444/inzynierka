import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ADVISOR_REPLY_DISCLAIMER } from '@nutriplan/contracts';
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
it('shows the composer immediately and starts the conversation when the first message is sent', async () => {
  const user = mount(`/advisor?mealPlanId=${planId}`);
  const input = screen.getByLabelText('Twoja wiadomość');
  expect(input).toBeEnabled();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.getByText('Cześć! W czym mogę pomóc?')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Dlaczego mam jeść tyle białka?' }),
  ).not.toBeInTheDocument();
  await screen.findByText('Wiadomości i kontekst trafiają do Groq.');
  expect(api.createConversation).not.toHaveBeenCalled();
  await user.type(input, 'Co jest w tym obiedzie?');
  await user.keyboard('{Enter}');
  await waitFor(() =>
    expect(api.sendAdvisorMessage).toHaveBeenCalledWith({
      id,
      content: 'Co jest w tym obiedzie?',
      onDelta: expect.any(Function),
    }),
  );
  expect(api.createConversation).toHaveBeenCalledWith({
    externalProcessingAccepted: true,
    mealPlanId: planId,
  });
});
it('retries the first message using the same conversation after a provider error', async () => {
  vi.mocked(api.sendAdvisorMessage).mockRejectedValueOnce(httpError(503));
  const user = mount();
  await user.type(screen.getByLabelText('Twoja wiadomość'), 'Jogurt sojowy?');
  const send = screen.getByRole('button', { name: 'Wyślij wiadomość' });
  await user.click(send);
  await screen.findByText(/chwilowo niedostępny/);
  expect(screen.getByLabelText('Twoja wiadomość')).toHaveValue('Jogurt sojowy?');
  await waitFor(() => expect(send).toBeEnabled());
  await user.click(send);
  await waitFor(() => expect(api.sendAdvisorMessage).toHaveBeenCalledTimes(2));
  expect(api.createConversation).toHaveBeenCalledTimes(1);
});
it('shows the pending bubble immediately and keeps one stored bubble after the reply', async () => {
  let resolve!: (value: typeof reply) => void;
  vi.mocked(api.sendAdvisorMessage).mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const user = mount(`/advisor?conversation=${id}`);
  await waitFor(() => expect(screen.getByLabelText('Twoja wiadomość')).toBeEnabled());
  await user.type(screen.getByLabelText('Twoja wiadomość'), 'Dlaczego mam jeść tyle białka?');
  await user.click(screen.getByRole('button', { name: 'Wyślij wiadomość' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Piszę…');
  const bubbles = within(screen.getByRole('list', { name: 'Wiadomości rozmowy' }));
  expect(bubbles.getByText('Dlaczego mam jeść tyle białka?')).toBeInTheDocument();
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
  expect(bubbles.getAllByText('Dlaczego mam jeść tyle białka?')).toHaveLength(1);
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
    if (status === 409)
      expect(screen.getByRole('button', { name: 'Odśwież rozmowę' })).toBeEnabled();
  },
);
it('loads history and displays assistant structure while treating markup as text', async () => {
  vi.mocked(api.getConversations).mockResolvedValue([conversation]);
  vi.mocked(api.getConversation).mockResolvedValue({
    ...conversation,
    messages: [
      { ...reply, id, role: 'USER', content: '**zwykły tekst**' },
      {
        ...reply,
        content: `### Białko\n\nKrótki akapit.\n\n- **Mięśnie**\n- Tkanki\n\n1. Pierwszy\n2. Drugi\n\n<script>alert("unsafe")</script>\n\n${ADVISOR_REPLY_DISCLAIMER}`,
      },
    ],
  });
  const user = mount();
  await user.click(screen.getByRole('button', { name: 'Historia rozmów' }));
  await user.click(await screen.findByRole('button', { name: /^Rozmowa / }));
  expect(await screen.findByText('<script>alert("unsafe")</script>')).toBeInTheDocument();
  const messages = within(screen.getByRole('list', { name: 'Wiadomości rozmowy' }));
  expect(messages.getByRole('heading', { name: 'Białko' })).toBeInTheDocument();
  expect(messages.getByText('Mięśnie', { selector: 'strong' })).toBeInTheDocument();
  expect(messages.getByText('Tkanki', { selector: 'ul li' })).toBeInTheDocument();
  expect(messages.getByText('Pierwszy', { selector: 'ol li' })).toBeInTheDocument();
  expect(messages.getByText('**zwykły tekst**')).toBeInTheDocument();
  expect(messages.queryByText(ADVISOR_REPLY_DISCLAIMER)).not.toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
  expect(api.getConversation).toHaveBeenCalledWith(id, expect.any(AbortSignal));
});
it('keeps the UI usable when AI returns a missing-profile error', async () => {
  vi.mocked(api.sendAdvisorMessage).mockRejectedValue(httpError(422, 'NUTRITION_PROFILE_REQUIRED'));
  const user = mount(`/advisor?conversation=${id}`);
  await waitFor(() => expect(screen.getByLabelText('Twoja wiadomość')).toBeEnabled());
  await user.type(screen.getByLabelText('Twoja wiadomość'), 'Czy można dodać jogurt do sosu?');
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
