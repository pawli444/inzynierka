import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import AdminBenchmarksPage from './AdminBenchmarksPage';
import {
  getBenchmarkJob,
  getBenchmarkSummary,
  listBenchmarkRuns,
  runBenchmarkDemo,
} from '../api/benchmarks';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'benchmark-admin' } }),
}));
vi.mock('../api/benchmarks', async (original) => ({
  ...(await original<typeof import('../api/benchmarks')>()),
  getBenchmarkJob: vi.fn(),
  getBenchmarkSummary: vi.fn(),
  listBenchmarkRuns: vi.fn(),
  runBenchmarkDemo: vi.fn(),
}));

it('runs an admin demo, follows its status and filters the displayed session', async () => {
  const id = '00000000-0000-4000-8000-000000000020';
  const when = '2026-11-25T18:30:00.000Z';
  const job = { id, scenarioId: 'S2' as const, startedAt: when };
  vi.mocked(runBenchmarkDemo).mockResolvedValue({
    ...job,
    state: 'RUNNING',
    measured: 0,
    finishedAt: null,
  });
  vi.mocked(getBenchmarkJob).mockResolvedValue({
    ...job,
    state: 'COMPLETE',
    measured: 3,
    finishedAt: when,
  });
  vi.mocked(listBenchmarkRuns).mockImplementation(async ({ sessionId }) => ({
    data: sessionId
      ? [
          {
            id,
            sessionId,
            scenarioId: 'S2',
            algorithm: 'GENETIC',
            split: 'tuning',
            status: 'FEASIBLE',
            feasible: true,
            timeLimitMs: 1000,
            solveTimeMs: 24,
            objectiveValue: 0.2,
            createdAt: when,
          },
        ]
      : [],
    meta: { page: 1, totalPages: 1 },
  }));
  vi.mocked(getBenchmarkSummary).mockImplementation(async ({ sessionId }) => ({
    data: sessionId
      ? [
          {
            algorithm: 'GENETIC',
            runs: 1,
            feasibleRuns: 1,
            feasibleRate: 1,
            medianSolveTimeMs: 24,
            medianObjectiveValue: 0.2,
          },
        ]
      : [],
    meta: { sessionId: sessionId ?? null },
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AdminBenchmarksPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Uruchom pomiar' }));
    await screen.findByText('Pomiar zakończony · S2');
    expect(runBenchmarkDemo).toHaveBeenCalledWith('S2', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Pokaż wyniki pomiaru' }));
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('rowheader', { name: 'GENETIC' })).toBeVisible();
    expect(table).toHaveTextContent('100%');
    expect(await screen.findByText('S2 · GENETIC · 1 s · FEASIBLE')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Algorytm'), 'GENETIC');
    expect(listBenchmarkRuns).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: id, algorithm: 'GENETIC' }),
      1,
      expect.any(AbortSignal),
    );
  } finally {
    cleanup();
    client.clear();
  }
});
