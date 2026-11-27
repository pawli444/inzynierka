import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import {
  getAdminNotifications,
  retryNotification,
  notificationStatus,
  type NotificationStatus,
} from '../api/admin-notifications';
import { apiError } from '../api/http';
import { AdminPagination } from '../components/AdminPagination';
import { ListSkeleton } from '../components/ListSkeleton';
import { ModalDialog } from '../components/ModalDialog';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const labels: Record<NotificationStatus, string> = {
  QUEUED: 'W kolejce',
  SENDING: 'Wysyłane',
  SENT: 'Wysłane',
  FAILED: 'Błąd wysyłki',
  SKIPPED: 'Pominięte',
  DEAD_LETTER: 'Wycofane z kolejki',
};
const time = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short' });

export function AdminNotificationsPage() {
  usePageTitle('Powiadomienia');
  const { user } = useAuth();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<NotificationStatus>();
  const [selected, setSelected] = useState<{
    id: string;
    subject: string;
    recipient: string;
  } | null>(null);
  const [notice, setNotice] = useState('');
  const key = ['admin-notifications', user?.id];
  const list = useQuery({
    queryKey: [...key, page, status],
    queryFn: ({ signal }) => getAdminNotifications(page, status, signal),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.data.some(({ status }) => status === 'QUEUED' || status === 'SENDING')
        ? 5000
        : false,
  });
  const retry = useMutation({
    mutationFn: retryNotification,
    onSuccess: async () => {
      setSelected(null);
      setNotice('Powiadomienie wróciło do kolejki wysyłki.');
      await client.invalidateQueries({ queryKey: key });
    },
    onError: () => client.invalidateQueries({ queryKey: key }),
  });

  return (
    <section className="admin-page">
      <h1>Powiadomienia</h1>
      <div className="form-row">
        <label className="form-field">
          Status wysyłki
          <select
            value={status ?? ''}
            onChange={(event) => {
              setStatus(
                event.target.value ? notificationStatus.parse(event.target.value) : undefined,
              );
              setPage(1);
            }}
          >
            <option value="">Wszystkie statusy</option>
            {notificationStatus.options.map((item) => (
              <option key={item} value={item}>
                {labels[item]}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary"
          disabled={list.isFetching}
          onClick={() => void list.refetch()}
        >
          Odśwież listę
        </button>
      </div>
      {notice && (
        <p role="status" className="success-message">
          {notice}
        </p>
      )}
      {list.isPending && <ListSkeleton label="Wczytuję powiadomienia…" />}
      {list.isError && (
        <p role="alert" className="error-message">
          {apiError(list.error)}
        </p>
      )}
      {list.data && (
        <>
          {!list.data.data.length && <p>Brak powiadomień dla tego filtra.</p>}
          <ul className="admin-delivery-list">
            {list.data.data.map((item) => (
              <li key={item.id}>
                <strong>{item.subject}</strong>
                <span>{item.recipient}</span>
                <span>
                  {labels[item.status]} · {item.transport} · Próby {item.attempts}
                </span>
                <time dateTime={item.createdAt}>{time.format(new Date(item.createdAt))}</time>
                {item.nextAttemptAt && (
                  <span>Następna próba {time.format(new Date(item.nextAttemptAt))}</span>
                )}
                {item.failureCode && <small>Kod błędu {item.failureCode}</small>}
                {(item.status === 'FAILED' || item.status === 'DEAD_LETTER') && (
                  <div className="form-actions">
                    <button
                      className="button secondary"
                      onClick={() => {
                        retry.reset();
                        setNotice('');
                        setSelected(item);
                      }}
                      aria-label={`Ponów wysyłkę: ${item.subject} dla ${item.recipient}`}
                    >
                      Ponów wysyłkę
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <AdminPagination
            page={page}
            totalPages={Math.ceil(list.data.meta.total / list.data.meta.limit)}
            setPage={setPage}
          />
        </>
      )}
      {selected && (
        <ModalDialog
          titleId="retry-notification"
          busy={retry.isPending}
          close={() => setSelected(null)}
        >
          <h2 id="retry-notification">Ponów wysyłkę</h2>
          <p>
            {selected.subject} · {selected.recipient}
          </p>
          {retry.isError && (
            <p role="alert" className="error-message">
              {axios.isAxiosError(retry.error) && retry.error.response?.status === 409
                ? 'Tej wiadomości nie można ponowić. Mogła wygasnąć lub zmienić status.'
                : apiError(retry.error)}
            </p>
          )}
          <div className="form-actions">
            <button
              className="button secondary"
              disabled={retry.isPending}
              onClick={() => setSelected(null)}
            >
              Wróć
            </button>
            <button
              className="button primary"
              disabled={retry.isPending}
              onClick={() => retry.mutate(selected.id)}
            >
              Dodaj do kolejki
            </button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
