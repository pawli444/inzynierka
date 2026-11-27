import { ListSkeleton } from '../components/ListSkeleton';
import { AdminOrderOverview } from '../components/AdminOrderOverview';
import { AdminRefundPanel } from '../components/AdminRefundPanel';
import { ModalDialog } from '../components/ModalDialog';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import axios from 'axios';
import { ArrowRight, ClipboardList, RefreshCw } from 'lucide-react';
import { getOrderHistory, changeOrderStatus, cancelOrder, orderStatusLabels } from '../api/orders';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { apiError } from '../api/http';

const timestamp = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
function orderError(error: unknown) {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 404) return 'Nie znaleziono zamówienia o takim identyfikatorze.';
    if (error.response?.status === 403) return 'Nie masz uprawnień do tego zamówienia.';
    if (error.response?.status === 409)
      return 'Status zamówienia zmienił się. Sprawdź aktualną historię przed ponowną próbą.';
  }
  return apiError(error);
}

export function AdminOrderStatusPage() {
  usePageTitle('Obsługa zamówienia');
  const { user } = useAuth();
  const client = useQueryClient();
  const [inputId, setInputId] = useState('');
  const [loadedId, setLoadedId] = useState('');
  const [inputError, setInputError] = useState('');
  const [reason, setReason] = useState('');
  const [success, setSuccess] = useState('');
  const [cancelReason, setCancelReason] = useState<string | null>(null);
  const queryKey = ['orders', 'history', user?.id, loadedId];
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) => getOrderHistory(loadedId, signal),
    enabled: !!loadedId,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.meta.cancellationStatus === 'PENDING' ? 15000 : false,
  });
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey }),
      client.invalidateQueries({ queryKey: ['admin-orders', user?.id] }),
      client.invalidateQueries({ queryKey: ['admin-order-stats', user?.id] }),
    ]);
  const change = useMutation({
    mutationFn: changeOrderStatus,
    onSuccess: async () => {
      setReason('');
      setSuccess('Zapisano zmianę statusu.');
      await refresh();
    },
    onError: async () => {
      await client.invalidateQueries({ queryKey });
    },
  });
  const cancellation = useMutation({
    mutationFn: cancelOrder,
    onSuccess: async ({ cancellationStatus }) => {
      setCancelReason(null);
      setSuccess(
        cancellationStatus === 'PENDING'
          ? 'Zlecono anulowanie zamówienia.'
          : 'Zamówienie zostało zamknięte.',
      );
      await refresh();
    },
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const busy = change.isPending || cancellation.isPending;
  const status = history.data?.meta.status;
  const cancellationPending = history.data?.meta.cancellationStatus === 'PENDING';
  const canCancel =
    !cancellationPending &&
    (status === 'PENDING_PAYMENT' || status === 'PAID' || status === 'CONFIRMED');
  const openOrder = (value: string) => {
    const parsed = z.string().uuid().safeParse(value.trim());
    if (!parsed.success) {
      setInputError('Podaj pełny identyfikator zamówienia w formacie UUID.');
      return;
    }
    setInputError('');
    setReason('');
    setSuccess('');
    change.reset();
    cancellation.reset();
    setCancelReason(null);
    const id = parsed.data.toLowerCase();
    setInputId(id);
    if (loadedId === id) void history.refetch();
    else setLoadedId(id);
  };
  const load = (event: FormEvent) => {
    event.preventDefault();
    openOrder(inputId);
  };
  const next = history.data?.meta.allowedNextStatuses[0];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (
      !next ||
      !history.data ||
      !reason.trim() ||
      busy ||
      cancellationPending ||
      history.isFetching ||
      history.isError
    )
      return;
    setSuccess('');
    change.mutate({
      id: loadedId,
      status: next,
      expectedStatus: history.data.meta.status,
      reason: reason.trim(),
    });
  };
  return (
    <section className="admin-page">
      <span className="eyebrow">
        <ClipboardList size={16} aria-hidden="true" /> Obsługa zamówień
      </span>
      <h1>Zamówienie pod kontrolą.</h1>
      <p className="lead">Sprawdź historię i zapisz kolejny etap realizacji.</p>
      <AdminOrderOverview userId={user?.id} openOrder={openOrder} busy={busy} />
      <form className="order-lookup" onSubmit={load} noValidate>
        <div className="form-field">
          <label htmlFor="order-id">Identyfikator zamówienia</label>
          <input
            id="order-id"
            value={inputId}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            aria-invalid={!!inputError}
            aria-describedby={inputError ? 'order-id-error' : undefined}
            onChange={(event) => {
              setInputId(event.target.value);
              setLoadedId('');
              setSuccess('');
              change.reset();
            }}
            placeholder="np. 123e4567-e89b-42d3-a456-426614174000"
          />
          {inputError && (
            <p id="order-id-error" className="field-error">
              {inputError}
            </p>
          )}
        </div>
        <button className="button primary" disabled={busy || history.isFetching} type="submit">
          Pokaż zamówienie <ArrowRight size={17} aria-hidden="true" />
        </button>
      </form>
      {history.isFetching && !history.data && <ListSkeleton label="Pobieramy bieżący status…" />}
      {history.isError && (
        <p role="alert" className="error-message">
          {orderError(history.error)}
        </p>
      )}
      {history.data && (
        <div className="order-workspace">
          <section className="order-panel" aria-labelledby="order-heading">
            <div className="order-summary">
              <div>
                <span className="eyebrow">Wybrane zamówienie</span>
                <h2 id="order-heading">{history.data.meta.orderNumber}</h2>
                <p className="order-id">{history.data.meta.orderId}</p>
              </div>
              <button
                type="button"
                className="button secondary"
                disabled={busy || history.isFetching}
                onClick={() => {
                  setSuccess('');
                  change.reset();
                  void history.refetch();
                }}
              >
                <RefreshCw size={16} aria-hidden="true" /> Odśwież
              </button>
            </div>
            <p className="status-badge">{orderStatusLabels[history.data.meta.status]}</p>
            {success && (
              <p role="status" className="success-message">
                {success}
              </p>
            )}
            {change.isError && (
              <p role="alert" className="error-message">
                {orderError(change.error)}
              </p>
            )}
            {cancellationPending ? (
              <p role="status" className="notice">
                Anulowanie w toku. Status aktualizuje się automatycznie.
              </p>
            ) : next ? (
              <form onSubmit={submit}>
                <p className="next-status">
                  Następny etap: <strong>{orderStatusLabels[next]}</strong>
                </p>
                <div className="form-field">
                  <label htmlFor="status-reason">Powód zmiany</label>
                  <textarea
                    id="status-reason"
                    rows={3}
                    maxLength={500}
                    required
                    value={reason}
                    disabled={busy}
                    onChange={(event) => setReason(event.target.value)}
                    aria-describedby="reason-hint"
                  />
                  <p className="input-hint" id="reason-hint">
                    Krótko opisz wykonaną czynność. Powód zostanie zapisany w historii zamówienia.
                  </p>
                </div>
                <button
                  className="button primary"
                  type="submit"
                  disabled={!reason.trim() || busy || history.isFetching || history.isError}
                >
                  {change.isPending ? 'Zapisujemy…' : `Zmień na: ${orderStatusLabels[next]}`}
                </button>
              </form>
            ) : (
              <p className="notice">
                Ten status nie wymaga ręcznej zmiany. Płatność i potwierdzenia dostaw aktualizują
                się po otrzymaniu potwierdzeń systemowych.
              </p>
            )}
            {canCancel && (
              <button
                className="button secondary"
                disabled={busy || history.isError}
                onClick={() => {
                  cancellation.reset();
                  setCancelReason('');
                }}
              >
                Anuluj zamówienie
              </button>
            )}
          </section>
          <section className="order-panel" aria-labelledby="history-heading">
            <h2 id="history-heading">Historia realizacji</h2>
            <ol className="order-timeline">
              {history.data.data.map((entry) => (
                <li key={entry.id}>
                  <span className="timeline-dot" aria-hidden="true" />
                  <div>
                    <h3>
                      {entry.from ? `${orderStatusLabels[entry.from]} → ` : ''}
                      {orderStatusLabels[entry.to]}
                    </h3>
                    <time dateTime={entry.createdAt}>
                      {timestamp.format(new Date(entry.createdAt))}
                    </time>
                    {entry.reason && <p>{entry.reason}</p>}
                    <small>{entry.actorId ? `Administrator · ${entry.actorId}` : 'System'}</small>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
      {history.data && user && (
        <AdminRefundPanel
          key={loadedId}
          orderId={loadedId}
          adminId={user.id}
          cancellationPending={cancellationPending || cancellation.isPending}
        />
      )}
      {cancelReason !== null && (
        <ModalDialog
          titleId="cancel-order-title"
          busy={cancellation.isPending}
          close={() => setCancelReason(null)}
        >
          <h2 id="cancel-order-title">Anuluj zamówienie {history.data?.meta.orderNumber}</h2>
          <p>Jeśli zamówienie zostało opłacone, rozliczenie zwrotu może potrwać.</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (canCancel && cancelReason.trim() && !busy && !history.isError) {
                setSuccess('');
                cancellation.mutate({ id: loadedId, reason: cancelReason.trim() });
              }
            }}
          >
            <div className="form-field">
              <label htmlFor="order-cancel-reason">Powód anulowania</label>
              <textarea
                id="order-cancel-reason"
                value={cancelReason}
                maxLength={500}
                required
                disabled={cancellation.isPending}
                onChange={(event) => setCancelReason(event.target.value)}
              />
            </div>
            {cancellation.isError && (
              <p role="alert" className="error-message">
                {apiError(cancellation.error)}
              </p>
            )}
            <div className="form-actions">
              <button
                className="button secondary"
                type="button"
                onClick={() => setCancelReason(null)}
                disabled={busy}
              >
                Wróć
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={busy || !canCancel || history.isError || !cancelReason.trim()}
              >
                Potwierdź anulowanie
              </button>
            </div>
          </form>
        </ModalDialog>
      )}
    </section>
  );
}
