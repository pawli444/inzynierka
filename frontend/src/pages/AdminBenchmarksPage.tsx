import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import {
  algorithms,
  getBenchmarkJob,
  getBenchmarkSummary,
  listBenchmarkRuns,
  runBenchmarkDemo,
  scenarios,
  type BenchmarkFilters,
} from '../api/benchmarks';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const labels: Record<string, string> = {
  RUNNING: 'Trwa pomiar',
  COMPLETE: 'Pomiar zakończony',
  COMPLETE_WITH_ERRORS: 'Pomiar zakończony z błędami',
  FAILED: 'Pomiar się nie powiódł',
  INTERRUPTED: 'Pomiar przerwany',
};
const format = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 3 });
const metric = (value: number | null) => (value === null ? '—' : format.format(value));

export default function AdminBenchmarksPage() {
  usePageTitle('Benchmarki');
  const { user } = useAuth();
  const [scenario, setScenario] = useState('');
  const [algorithm, setAlgorithm] = useState('');
  const [demo, setDemo] = useState('S2');
  const [sessionId, setSessionId] = useState('');
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const jobId = z.uuid().safeParse(params.get('job')).data ?? '';
  const filters: BenchmarkFilters = {
    scenarioId: scenario || undefined,
    algorithm: algorithm || undefined,
    sessionId: sessionId || undefined,
  };
  const start = useMutation({
    mutationFn: runBenchmarkDemo,
    onSuccess: ({ id }) => setParams({ job: id }, { replace: true }),
  });
  const job = useQuery({
    queryKey: ['benchmark-job', user?.id, jobId],
    queryFn: ({ signal }) => getBenchmarkJob(jobId, signal),
    enabled: Boolean(jobId),
    refetchInterval: ({ state }) =>
      state.status !== 'error' && (!state.data || state.data.state === 'RUNNING') ? 1000 : false,
    retry: false,
  });
  const busy =
    start.isPending ||
    (Boolean(jobId) && !job.isError && (!job.data || job.data.state === 'RUNNING'));
  const runs = useQuery({
    queryKey: ['benchmark-runs', user?.id, filters, page],
    queryFn: ({ signal }) => listBenchmarkRuns(filters, page, signal),
    retry: false,
  });
  const summary = useQuery({
    queryKey: ['benchmark-summary', user?.id, filters],
    queryFn: ({ signal }) => getBenchmarkSummary(filters, signal),
    retry: false,
  });
  const showSession = (id: string) => {
    setScenario('');
    setAlgorithm('');
    setSessionId(id);
    setPage(1);
  };
  return (
    <section className="admin-page">
      <h1>Benchmarki optymalizacji</h1>
      <section className="order-panel" aria-labelledby="benchmark-demo-heading">
        <h2 id="benchmark-demo-heading">Przebieg demonstracyjny</h2>
        <p className="input-hint">
          Jedna instancja syntetyczna i po jednym pomiarze dla każdej metody.
        </p>
        <form
          className="menu-filters"
          onSubmit={(event) => {
            event.preventDefault();
            start.mutate(demo);
          }}
        >
          <div className="form-field">
            <label htmlFor="demo-scenario">Scenariusz demonstracji</label>
            <select
              id="demo-scenario"
              value={demo}
              onChange={(event) => setDemo(event.target.value)}
              disabled={busy}
            >
              {scenarios.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </div>
          <button type="submit" className="button primary" disabled={busy}>
            Uruchom pomiar
          </button>
        </form>
        {start.isError && (
          <p role="alert" className="error-message">
            {apiError(start.error)}
          </p>
        )}
        {job.isError && (
          <p role="alert" className="error-message">
            {apiError(job.error)}{' '}
            <button type="button" className="text-link" onClick={() => void job.refetch()}>
              Sprawdź ponownie
            </button>
          </p>
        )}
        {busy && !job.data && <p role="status">Przygotowuję pomiar…</p>}
        {job.data && (
          <p role="status">
            {labels[job.data.state]} · {job.data.scenarioId}
          </p>
        )}
        {job.data && job.data.measured > 0 && (
          <button
            type="button"
            className="button secondary"
            onClick={() => showSession(job.data.id)}
          >
            Pokaż wyniki pomiaru
          </button>
        )}
      </section>
      <section className="order-panel" aria-labelledby="benchmark-summary-heading">
        <h2 id="benchmark-summary-heading">Podsumowanie sesji</h2>
        <div className="menu-filters">
          <div className="form-field">
            <label htmlFor="benchmark-scenario">Scenariusz</label>
            <select
              id="benchmark-scenario"
              value={scenario}
              onChange={(event) => {
                setScenario(event.target.value);
                setPage(1);
              }}
            >
              <option value="">Wszystkie</option>
              {scenarios.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="benchmark-algorithm">Algorytm</label>
            <select
              id="benchmark-algorithm"
              value={algorithm}
              onChange={(event) => {
                setAlgorithm(event.target.value);
                setPage(1);
              }}
            >
              <option value="">Wszystkie</option>
              {algorithms.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </div>
          {sessionId && (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setSessionId('');
                setPage(1);
              }}
            >
              Wszystkie sesje
            </button>
          )}
        </div>
        {summary.isPending && <p role="status">Wczytuję podsumowanie…</p>}
        {summary.isError && (
          <p role="alert" className="error-message">
            {apiError(summary.error)}
          </p>
        )}
        {summary.data?.data.length === 0 && <p>Brak wyników dla tych filtrów.</p>}
        {summary.data && summary.data.data.length > 0 && (
          <div className="plan-swap-impact overflow-x-auto">
            <table>
              <caption>{sessionId ? 'Wybrana sesja' : 'Najnowsza pasująca sesja'}</caption>
              <thead>
                <tr>
                  <th scope="col">Algorytm</th>
                  <th scope="col">Mediana czasu</th>
                  <th scope="col">Mediana Z</th>
                  <th scope="col">Dopuszczalne</th>
                </tr>
              </thead>
              <tbody>
                {summary.data.data.map((row) => (
                  <tr key={row.algorithm}>
                    <th scope="row">{row.algorithm}</th>
                    <td>{metric(row.medianSolveTimeMs)} ms</td>
                    <td>{metric(row.medianObjectiveValue)}</td>
                    <td>
                      {row.feasibleRuns}/{row.runs} ({metric(row.feasibleRate * 100)}%)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="order-panel" aria-labelledby="benchmark-runs-heading">
        <h2 id="benchmark-runs-heading">Zapisane pomiary</h2>
        {runs.isPending && <p role="status">Wczytuję pomiary…</p>}
        {runs.isError && (
          <p role="alert" className="error-message">
            {apiError(runs.error)}
          </p>
        )}
        {runs.data?.data.length === 0 && <p>Brak zapisanych pomiarów.</p>}
        {runs.data && (
          <>
            <ul className="plan-meal-list">
              {runs.data.data.map((row) => (
                <li key={row.id}>
                  <p>
                    {row.scenarioId} · {row.algorithm} · {row.timeLimitMs / 1000} s · {row.status}
                  </p>
                  <p>
                    {metric(row.solveTimeMs)} ms · Z {metric(row.objectiveValue)}
                  </p>
                  {!sessionId && (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => showSession(row.sessionId)}
                    >
                      Otwórz sesję
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {runs.data.meta.totalPages > 1 && (
              <nav className="menu-pagination" aria-label="Strony pomiarów">
                <button
                  type="button"
                  className="button secondary"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Poprzednia
                </button>
                <span>
                  {page} z {runs.data.meta.totalPages}
                </span>
                <button
                  type="button"
                  className="button secondary"
                  disabled={page >= runs.data.meta.totalPages}
                  onClick={() => setPage(page + 1)}
                >
                  Następna
                </button>
              </nav>
            )}
          </>
        )}
      </section>
    </section>
  );
}
