import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Truck } from 'lucide-react';
import { getMyDeliveries, rescheduleDelivery } from '../api/routes';
import { firstDeliveryDate } from '../api/meal-plans';
import { apiError } from '../api/http';
import { ListSkeleton } from '../components/ListSkeleton';
import { DeliveryWindowForm } from '../components/DeliveryWindowForm';
import { CustomerEmpty, CustomerPage, CustomerStatus } from '../components/CustomerPage';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const deliveryStatus = {
  SCHEDULED: 'Zaplanowana',
  ASSIGNED: 'Przypisana do trasy',
  IN_TRANSIT: 'W drodze',
  DELIVERED: 'Dostarczona',
  FAILED: 'Nieudana',
  CANCELLED: 'Anulowana',
};
const deliveryTone = {
  SCHEDULED: 'neutral',
  ASSIGNED: 'neutral',
  IN_TRANSIT: 'pending',
  DELIVERED: 'positive',
  FAILED: 'problem',
  CANCELLED: 'neutral',
} as const;
const time = new Intl.DateTimeFormat('pl-PL', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});
const deliveryDateTime = new Intl.DateTimeFormat('pl-PL', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Warsaw',
});
const deliveryDay = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'full', timeZone: 'UTC' });

export function DeliveriesPage() {
  usePageTitle('Moje dostawy');
  const { user } = useAuth();
  const [params] = useSearchParams();
  const orderId = z.uuid().safeParse(params.get('orderId')).data;
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [change, setChange] = useState<{ id: string; date: string }>();
  const [notice, setNotice] = useState('');
  const deliveries = useQuery({
    queryKey: ['my-deliveries', user?.id, orderId, page],
    queryFn: ({ signal }) => getMyDeliveries(page, signal, orderId),
    refetchInterval: 15_000,
  });
  const reschedule = useMutation({
    mutationFn: rescheduleDelivery,
    onSuccess: async (delivery) => {
      setNotice(`Nowy termin dostawy to ${deliveryDay.format(new Date(delivery.deliveryDate))}.`);
      setChange(undefined);
      await client.invalidateQueries({ queryKey: ['my-deliveries', user?.id] });
    },
  });
  return (
    <CustomerPage
      title="Moje dostawy"
      description="Sprawdź, kiedy przyjadą posiłki i czy możesz zmienić termin."
      icon={Truck}
    >
      <div className="customer-split">
        <section aria-labelledby="delivery-list-heading">
          <div className="customer-list-heading">
            <h2 id="delivery-list-heading">{orderId ? 'Dostawy zamówienia' : 'Terminy dostaw'}</h2>
            {orderId && (
              <Link
                className="text-link customer-action"
                to="/deliveries"
                onClick={() => setPage(1)}
              >
                Pokaż wszystkie dostawy
              </Link>
            )}
          </div>
          {notice && (
            <p role="status" className="success-message">
              {notice}
            </p>
          )}
          {deliveries.isPending && <ListSkeleton label="Wczytuję dostawy…" />}
          {deliveries.isError && (
            <p className="error-message" role="alert">
              Nie udało się wczytać dostaw.{' '}
              <button className="text-link" type="button" onClick={() => void deliveries.refetch()}>
                Spróbuj ponownie
              </button>
            </p>
          )}
          {deliveries.data && (
            <>
              {deliveries.data.data.length ? (
                <ul className="customer-cards">
                  {deliveries.data.data.map((delivery) => (
                    <li className="customer-card" key={delivery.id}>
                      <div className="customer-card-top">
                        <h3 className="first-letter:uppercase">
                          <time dateTime={delivery.deliveryDate}>
                            {deliveryDay.format(new Date(delivery.deliveryDate))}
                          </time>
                        </h3>
                        <CustomerStatus tone={deliveryTone[delivery.status]}>
                          {deliveryStatus[delivery.status]}
                        </CustomerStatus>
                      </div>
                      <div className="account-muted">
                        {delivery.originalDate &&
                          delivery.originalDate !== delivery.deliveryDate && (
                            <p>
                              Pierwotny termin {deliveryDay.format(new Date(delivery.originalDate))}
                            </p>
                          )}
                        <p>
                          Okno dostawy {delivery.timeWindowFrom}–{delivery.timeWindowTo} UTC
                        </p>
                        {delivery.estimatedAt && (
                          <p>
                            Przewidywany przyjazd {time.format(new Date(delivery.estimatedAt))} UTC
                          </p>
                        )}
                        {delivery.deliveredAt && (
                          <p>Dostarczono o {time.format(new Date(delivery.deliveredAt))} UTC</p>
                        )}
                      </div>
                      <Link
                        className="text-link customer-action self-start"
                        to={`/orders/${delivery.orderId}`}
                      >
                        Zobacz zamówienie
                      </Link>
                      {delivery.canReschedule && delivery.rescheduleUntil && (
                        <div className="delivery-change">
                          <p className="input-hint">
                            Zmiana możliwa do{' '}
                            {deliveryDateTime.format(new Date(delivery.rescheduleUntil))} czasu
                            polskiego.
                          </p>
                          {change?.id === delivery.id ? (
                            <form
                              onSubmit={(event) => {
                                event.preventDefault();
                                reschedule.mutate(change);
                              }}
                            >
                              <div className="form-field">
                                <label htmlFor={`date-${delivery.id}`}>Nowy termin dostawy</label>
                                <input
                                  id={`date-${delivery.id}`}
                                  type="date"
                                  required
                                  value={change.date}
                                  disabled={reschedule.isPending}
                                  min={[firstDeliveryDate(), delivery.originalDate ?? '']
                                    .sort()
                                    .at(-1)}
                                  max={delivery.lastRescheduleDate}
                                  onChange={(event) =>
                                    setChange({ id: delivery.id, date: event.target.value })
                                  }
                                />
                              </div>
                              <p className="input-hint">
                                Zachowasz posiłki i cenę. Dostawa w dotychczasowym terminie zostanie
                                pominięta.
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  className="button primary"
                                  disabled={
                                    reschedule.isPending ||
                                    !change.date ||
                                    change.date === delivery.deliveryDate
                                  }
                                >
                                  Zapisz termin
                                </button>
                                <button
                                  className="button secondary"
                                  type="button"
                                  disabled={reschedule.isPending}
                                  onClick={() => setChange(undefined)}
                                >
                                  Wróć
                                </button>
                              </div>
                              {reschedule.isError && (
                                <p className="error-message" role="alert">
                                  {apiError(
                                    reschedule.error,
                                    'Nie udało się zmienić terminu dostawy.',
                                  )}
                                </p>
                              )}
                            </form>
                          ) : (
                            <button
                              className="button secondary"
                              type="button"
                              disabled={reschedule.isPending}
                              onClick={() => {
                                reschedule.reset();
                                setNotice('');
                                setChange({ id: delivery.id, date: '' });
                              }}
                            >
                              Przełóż dostawę
                            </button>
                          )}
                        </div>
                      )}
                      {delivery.status === 'SCHEDULED' && delivery.canReschedule === false && (
                        <p className="input-hint">Minął termin zmiany tej dostawy.</p>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <CustomerEmpty
                  title={orderId ? 'Brak dostaw dla tego zamówienia' : 'Brak dostaw na tej stronie'}
                  icon={Truck}
                >
                  {page === 1 && !orderId && (
                    <Link className="button secondary" to="/orders">
                      Zobacz zamówienia
                    </Link>
                  )}
                </CustomerEmpty>
              )}
              {(page > 1 || deliveries.data.meta.hasNextPage) && (
                <nav className="menu-pagination" aria-label="Strony dostaw">
                  <button
                    className="button secondary"
                    type="button"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Poprzednia
                  </button>
                  <span>Strona {page}</span>
                  <button
                    className="button secondary"
                    type="button"
                    disabled={!deliveries.data.meta.hasNextPage}
                    onClick={() => setPage(page + 1)}
                  >
                    Następna
                  </button>
                </nav>
              )}
            </>
          )}
        </section>
        {user && <DeliveryWindowForm userId={user.id} />}
      </div>
    </CustomerPage>
  );
}
