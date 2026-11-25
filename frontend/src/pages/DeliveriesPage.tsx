import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getMyDeliveries } from '../api/routes';
import { ListSkeleton } from '../components/ListSkeleton';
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
const time = new Intl.DateTimeFormat('pl-PL', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});

export function DeliveriesPage() {
  usePageTitle('Moje dostawy');
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const deliveries = useQuery({
    queryKey: ['my-deliveries', user?.id, page],
    queryFn: ({ signal }) => getMyDeliveries(page, signal),
    refetchInterval: 15_000,
  });
  return (
    <section className="reading-page">
      <h1>Moje dostawy</h1>
      {deliveries.isPending && <ListSkeleton label="Wczytuję dostawy…" />}
      {deliveries.isError && (
        <p role="alert">
          Nie udało się wczytać dostaw.{' '}
          <button className="text-link" type="button" onClick={() => void deliveries.refetch()}>
            Spróbuj ponownie
          </button>
        </p>
      )}
      {deliveries.data && (
        <>
          {deliveries.data.data.length ? (
            <ul className="customer-order-list">
              {deliveries.data.data.map((delivery) => (
                <li className="order-panel" key={delivery.id}>
                  <div>
                    <h2>{delivery.deliveryDate}</h2>
                    <p>
                      Okno dostawy {delivery.timeWindowFrom}–{delivery.timeWindowTo} UTC
                    </p>
                    {delivery.estimatedAt && (
                      <p>Przewidywany przyjazd {time.format(new Date(delivery.estimatedAt))} UTC</p>
                    )}
                    {delivery.deliveredAt && (
                      <p>Dostarczono o {time.format(new Date(delivery.deliveredAt))} UTC</p>
                    )}
                    <Link className="text-link" to={`/orders/${delivery.orderId}`}>
                      Zobacz zamówienie
                    </Link>
                  </div>
                  <span className="status-badge">{deliveryStatus[delivery.status]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Brak dostaw na tej stronie.</p>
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
  );
}
