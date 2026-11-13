import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { ApiFeedback } from './ApiFeedback';
import { ErrorBoundary } from './ErrorBoundary';
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.useRealTimers();
});
function setup() {
  let result: number | 'offline' | 'cancel' = 200;
  const http = axios.create({
    adapter: async (config) => {
      if (result === 'cancel') throw new CanceledError();
      if (result === 'offline') throw new AxiosError('Network failure', 'ERR_NETWORK', config);
      const response = {
        status: result,
        statusText: 'Test response',
        headers: new AxiosHeaders(),
        config,
        data:
          result === 409
            ? { error: { code: 'PLAN_STALE', message: 'private internal details' } }
            : {},
      };
      if (result >= 400)
        throw new AxiosError('Private upstream failure', undefined, config, undefined, response);
      return response;
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <ApiFeedback http={http} />
    </QueryClientProvider>,
  );
  return {
    client,
    request: async (status: typeof result) => {
      result = status;
      await act(async () => {
        await http.get('/fixture').catch(() => undefined);
      });
    },
  };
}
it('shows a connection banner on a network failure and clears it after a real response', async () => {
  const { request } = setup();
  await request('offline');
  expect(screen.getByRole('status')).toHaveTextContent('Nie można połączyć się z API');
  expect(screen.getByRole('alert')).toHaveTextContent('chwilowo niedostępne');
  await request(200);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
it('maps API codes to Polish messages, deduplicates notices and permits dismissal', async () => {
  const { request } = setup();
  await request(409);
  await request(409);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('Wygeneruj i zaakceptuj nowy jadłospis');
  expect(screen.queryByText(/private internal/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Zamknij powiadomienie' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('keeps normal missing-resource/auth bootstrap and cancelled requests quiet', async () => {
  const { request } = setup();
  await request(401);
  await request(404);
  await request('cancel');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
it('reacts to offline/online browser events without replaying mutations', async () => {
  const { client } = setup();
  const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue();
  fireEvent(window, new Event('offline'));
  expect(screen.getByRole('status')).toHaveTextContent('Brak połączenia z internetem');
  expect(screen.getByRole('button', { name: 'Odśwież dane' })).toBeDisabled();
  fireEvent(window, new Event('online'));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(refetch).not.toHaveBeenCalled();
});
it('automatically removes notices after ten seconds', async () => {
  vi.useFakeTimers();
  const { request } = setup();
  await request(503);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(10000));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('contains a render failure with recovery actions and hides internal error details', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  function Broken(): never {
    throw new Error('sensitive error detail');
  }
  const expectedError = (event: ErrorEvent) => {
    if (event.error?.message === 'sensitive error detail') event.preventDefault();
  };
  window.addEventListener('error', expectedError);
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>,
  );
  expect(
    screen.getByRole('heading', { name: 'Nie udało się wyświetlić strony' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Odśwież stronę' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Wróć na początek' })).toHaveAttribute('href', '/');
  expect(screen.queryByText('sensitive error detail')).not.toBeInTheDocument();
  window.removeEventListener('error', expectedError);
});
