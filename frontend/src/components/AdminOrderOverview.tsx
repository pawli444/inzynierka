import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { orderStatusSchema } from '@nutriplan/contracts';
import { z } from 'zod';
import {
  getAdminOrders,
  getAdminOrderStats,
  orderStatusLabels,
  type AdminOrderFilters,
} from '../api/orders';
import { apiError } from '../api/http';
import { pln } from '../api/meals';

const filtersSchema = z.object({
  status: orderStatusSchema.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  userId: z.uuid().optional(),
});
const dateUtc = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeZone: 'UTC' });

export function AdminOrderOverview({
  userId,
  openOrder,
  busy,
}: {
  userId?: string;
  openOrder: (id: string) => void;
  busy: boolean;
}) {
  const [filters, setFilters] = useState<AdminOrderFilters>({});
  const [page, setPage] = useState(1);
  const [showStats, setShowStats] = useState(false);
  const [error, setError] = useState('');
  const orders = useQuery({
    queryKey: ['admin-orders', userId, filters, page],
    queryFn: ({ signal }) => getAdminOrders(filters, page, signal),
    retry: false,
  });
  const stats = useQuery({
    queryKey: ['admin-order-stats', userId, filters],
    queryFn: ({ signal }) => getAdminOrderStats(filters, signal),
    enabled: showStats,
    retry: false,
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = filtersSchema.safeParse(
      Object.fromEntries(
        [...form.entries()]
          .filter(([, value]) => String(value).trim())
          .map(([key, value]) => [key, String(value).trim()]),
      ),
    );
    if (
      !parsed.success ||
      (parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to)
    ) {
      setError('Sprawdź zakres dat i identyfikator klienta.');
      return;
    }
    setError('');
    setPage(1);
    setFilters(parsed.data);
  };
  return (
    <section className="order-panel" aria-labelledby="admin-orders-heading">
      <h2 id="admin-orders-heading">Lista zamówień</h2>
      <form className="menu-filters" onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="orders-status-filter">Status</label>
          <select id="orders-status-filter" name="status" defaultValue="">
            <option value="">Wszystkie</option>
            {Object.entries(orderStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="orders-from">Złożone od (UTC)</label>
          <input type="date" name="from" id="orders-from" />
        </div>
        <div className="form-field">
          <label htmlFor="orders-to">Złożone do (UTC)</label>
          <input type="date" name="to" id="orders-to" />
        </div>
        <div className="form-field">
          <label htmlFor="orders-customer">Identyfikator klienta</label>
          <input name="userId" id="orders-customer" maxLength={36} spellCheck={false} />
        </div>
        <button type="submit" className="button secondary" disabled={busy}>
          Filtruj zamówienia
        </button>
      </form>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      {orders.isPending && <p role="status">Wczytuję listę zamówień…</p>}
      {orders.isError && (
        <p role="alert" className="error-message">
          {apiError(orders.error)}
        </p>
      )}
      {orders.data?.data.length === 0 && <p>Brak zamówień dla tych filtrów.</p>}
      {orders.data && orders.data.data.length > 0 && (
        <ul className="plan-meal-list">
          {orders.data.data.map((order) => (
            <li key={order.id}>
              <button
                className="text-link"
                type="button"
                disabled={busy}
                onClick={() => openOrder(order.id)}
              >
                {order.orderNumber}
              </button>
              <p>
                {orderStatusLabels[order.status]} · {dateUtc.format(new Date(order.createdAt))} ·{' '}
                {pln(order.totalPln)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {orders.data && orders.data.meta.totalPages > 1 && (
        <nav className="menu-pagination" aria-label="Strony zamówień administratora">
          <button
            type="button"
            className="button secondary"
            disabled={page <= 1 || busy}
            onClick={() => setPage(page - 1)}
          >
            Poprzednia
          </button>
          <span>
            {page} z {orders.data.meta.totalPages}
          </span>
          <button
            type="button"
            className="button secondary"
            disabled={page >= orders.data.meta.totalPages || busy}
            onClick={() => setPage(page + 1)}
          >
            Następna
          </button>
        </nav>
      )}
      <button
        className="button secondary"
        type="button"
        aria-expanded={showStats}
        onClick={() => setShowStats(!showStats)}
      >
        {showStats ? 'Ukryj statystyki' : 'Pokaż statystyki'}
      </button>
      {showStats && (
        <div className="plan-swap-impact">
          {stats.isPending && <p role="status">Wczytuję statystyki zamówień…</p>}
          {stats.isError && (
            <p role="alert" className="error-message">
              {apiError(stats.error)}
            </p>
          )}
          {stats.data?.data.length === 0 && <p>Brak zamówień w tym zakresie.</p>}
          {stats.data && stats.data.data.length > 0 && (
            <table>
              <caption>
                Zamówienia od {stats.data.meta.from} do {stats.data.meta.to} (UTC)
              </caption>
              <thead>
                <tr>
                  <th scope="col">Dzień</th>
                  <th scope="col">Status</th>
                  <th scope="col">Liczba</th>
                  <th scope="col">Wartość</th>
                </tr>
              </thead>
              <tbody>
                {stats.data.data.map((row) => (
                  <tr key={`${row.date}:${row.status}`}>
                    <td>{row.date}</td>
                    <td>{orderStatusLabels[row.status]}</td>
                    <td>{row.count}</td>
                    <td>{pln(row.totalPln)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
