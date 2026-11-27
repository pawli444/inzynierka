import { ListSkeleton } from '../components/ListSkeleton';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { Package, ReceiptText } from 'lucide-react';
import {
  getCustomerOrders,
  getCustomerOrderDetails,
  getOrderHistory,
  customerOrderFilters,
  orderStatusLabels,
} from '../api/orders';
import { getPayment } from '../api/checkout';
import { pln, categoryLabels } from '../api/meals';
import { apiError } from '../api/http';
import { CustomerEmpty, CustomerPage, CustomerStatus } from '../components/CustomerPage';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
const date = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(value));
const timestamp = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(value),
  );

function OrderStatus({ status }: { status: keyof typeof orderStatusLabels }) {
  const tone = {
    PENDING_PAYMENT: 'pending',
    PAID: 'positive',
    CONFIRMED: 'positive',
    IN_PREPARATION: 'pending',
    OUT_FOR_DELIVERY: 'pending',
    DELIVERED: 'positive',
    CANCELLED: 'problem',
    REFUNDED: 'neutral',
  } as const;
  return <CustomerStatus tone={tone[status]}>{orderStatusLabels[status]}</CustomerStatus>;
}

export function OrdersPage() {
  usePageTitle('Twoje zamówienia');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const parsed = customerOrderFilters.safeParse(Object.fromEntries(params.entries()));
  const query = useQuery({
    queryKey: ['customer-orders', user?.id, params.toString()],
    queryFn: ({ signal }) => getCustomerOrders(parsed.success ? parsed.data : { page: 1 }, signal),
    enabled: parsed.success,
    retry: false,
  });
  const page = (value: number) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('page', String(value));
      return next;
    });
  return (
    <CustomerPage
      title="Twoje zamówienia"
      description="Sprawdź płatność, status realizacji i terminy dostaw."
      icon={Package}
    >
      <div className="customer-list-heading">
        <h2>Historia zamówień</h2>
        <div className="form-field customer-filter">
          <label htmlFor="order-filter">Status zamówienia</label>
          <select
            id="order-filter"
            value={params.get('status') ?? ''}
            onChange={(event) =>
              setParams(event.target.value ? { status: event.target.value } : {})
            }
          >
            <option value="">Wszystkie statusy</option>
            {Object.entries(orderStatusLabels).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!parsed.success && (
        <p className="error-message" role="alert">
          Nieprawidłowe filtry w adresie.{' '}
          <button className="text-link" onClick={() => setParams({})}>
            Wyczyść filtry
          </button>
        </p>
      )}
      {parsed.success && query.isPending && <ListSkeleton label="Wczytuję zamówienia…" />}
      {query.isError && (
        <p className="error-message" role="alert">
          {apiError(query.error)}{' '}
          <button className="text-link" onClick={() => void query.refetch()}>
            Ponów wczytywanie zamówień
          </button>
        </p>
      )}
      {parsed.success && query.data && (
        <>
          {query.data.data.length ? (
            <ul className="customer-cards customer-cards-grid">
              {query.data.data.map((order) => (
                <li className="customer-card" key={order.id}>
                  <div className="customer-card-top">
                    <h3>
                      <Link to={`/orders/${order.id}`} className="text-link">
                        {order.orderNumber}
                      </Link>
                    </h3>
                    <OrderStatus status={order.status} />
                  </div>
                  <p className="account-muted">
                    {date(order.startDate)} - {date(order.endDate)}
                  </p>
                  <strong>{pln(order.totalPln)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <CustomerEmpty
              title={
                parsed.data.status
                  ? 'Brak zamówień dla tego filtra'
                  : 'Brak zamówień na tej stronie'
              }
              icon={Package}
            >
              {parsed.data.status ? (
                <button className="button secondary" type="button" onClick={() => setParams({})}>
                  Pokaż wszystkie zamówienia
                </button>
              ) : (
                query.data.meta.page === 1 && (
                  <Link to="/meal-plan" className="button primary">
                    Zaplanuj tydzień
                  </Link>
                )
              )}
            </CustomerEmpty>
          )}
          {(query.data.meta.page > 1 || query.data.meta.totalPages > 1) && (
            <nav className="menu-pagination" aria-label="Strony zamówień">
              <button
                className="button secondary"
                disabled={query.data.meta.page <= 1}
                onClick={() => page(query.data!.meta.page - 1)}
              >
                Poprzednia
              </button>
              <span>
                Strona {query.data.meta.page} z {Math.max(1, query.data.meta.totalPages)}
              </span>
              <button
                className="button secondary"
                disabled={query.data.meta.page >= query.data.meta.totalPages}
                onClick={() => page(query.data!.meta.page + 1)}
              >
                Następna
              </button>
            </nav>
          )}
        </>
      )}
    </CustomerPage>
  );
}
const stages = [
  'PENDING_PAYMENT',
  'PAID',
  'CONFIRMED',
  'IN_PREPARATION',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;
export function OrderDetailsPage() {
  usePageTitle('Szczegóły zamówienia');
  const { user } = useAuth();
  const { id = '' } = useParams();
  const valid = z.uuid().safeParse(id).success;
  const [started] = useState(() => Date.now());
  const query = useQuery({
    queryKey: ['customer-order', user?.id, id],
    enabled: valid,
    retry: false,
    queryFn: async ({ signal }) => {
      const [order, history] = await Promise.all([
        getCustomerOrderDetails(id, signal),
        getOrderHistory(id, signal),
      ]);
      if (order.id !== id || history.meta.orderId !== id || order.status !== history.meta.status)
        throw new Error('Order changed during read');
      return { order, history };
    },
    refetchInterval: (query) =>
      query.state.data &&
      ['DELIVERED', 'CANCELLED', 'REFUNDED'].includes(query.state.data.order.status)
        ? false
        : 10000,
  });
  const payment = useQuery({
    queryKey: ['customer-order-payment', user?.id, id],
    queryFn: ({ signal }) => getPayment(id, signal),
    enabled: valid,
    retry: false,
    refetchInterval: () =>
      Date.now() - started < 120000 && query.data?.order.status === 'PENDING_PAYMENT'
        ? 2000
        : false,
  });
  const order = query.data?.order,
    history = query.data?.history;
  const stage = stages.findIndex((value) => value === order?.status);
  const expired = payment.data?.status === 'EXPIRED',
    elapsed =
      !!payment.data?.sessionExpiresAt && Date.parse(payment.data.sessionExpiresAt) <= Date.now();
  return (
    <CustomerPage
      title={order ? `Zamówienie ${order.orderNumber}` : 'Szczegóły zamówienia'}
      icon={ReceiptText}
      back={{ to: '/orders', label: 'Wszystkie zamówienia' }}
    >
      {!valid && (
        <p className="error-message" role="alert">
          Nieprawidłowy identyfikator zamówienia.
        </p>
      )}
      {valid && query.isPending && <ListSkeleton label="Wczytuję historię…" />}
      {query.isError && (
        <p className="error-message" role="alert">
          Nie udało się wczytać aktualnych szczegółów. Zamówienie mogło zmienić stan lub nie masz do
          niego dostępu.{' '}
          <button className="text-link" onClick={() => void query.refetch()}>
            Odśwież szczegóły
          </button>
        </p>
      )}
      {order && history && !query.isError && (
        <>
          <div className="order-panel mb-5">
            <div className="customer-card-top mb-4">
              <h2>Podsumowanie</h2>
              <OrderStatus status={order.status} />
            </div>
            <dl className="customer-facts">
              <div>
                <dt>Termin</dt>
                <dd>
                  {date(order.startDate)} - {date(order.endDate)}
                </dd>
              </div>
              <div>
                <dt>Adres dostawy</dt>
                <dd>
                  {order.addressSnapshot.street}, {order.addressSnapshot.postalCode}{' '}
                  {order.addressSnapshot.city}
                </dd>
              </div>
              <div>
                <dt>Łącznie</dt>
                <dd>{pln(order.totalPln)}</dd>
              </div>
            </dl>
            {stage >= 0 && (
              <ol className="fulfilment-progress" aria-label="Postęp realizacji">
                {stages.map((value, index) => (
                  <li
                    key={value}
                    aria-current={index === stage ? 'step' : undefined}
                    className={index <= stage ? 'stage-reached' : ''}
                  >
                    {orderStatusLabels[value]}
                  </li>
                ))}
              </ol>
            )}
            {order.status === 'PENDING_PAYMENT' && (
              <>
                {payment.isError ? (
                  <p className="error-message" role="alert">
                    Status płatności jest chwilowo niedostępny. Historia zamówienia pozostaje
                    dostępna.
                  </p>
                ) : expired ? (
                  <p role="status">
                    Stripe potwierdził wygaśnięcie sesji.
                    {order.status === 'PENDING_PAYMENT'
                      ? ' Czekamy na aktualizację zamówienia przez serwer.'
                      : ''}
                  </p>
                ) : elapsed ? (
                  <p role="status">
                    Termin sesji minął. Oczekujemy na wynik od serwera; to jeszcze nie potwierdzenie
                    anulowania.
                  </p>
                ) : (
                  <p role="status">Zamówienie oczekuje na potwierdzenie wpłaty.</p>
                )}
                <Link className="button primary" to={`/orders/success?orderId=${id}`}>
                  Sprawdź płatność
                </Link>
              </>
            )}
            {order.status === 'CANCELLED' && (
              <p>Serwer potwierdził anulowanie zamówienia. Nowy zakup wymaga nowego planu.</p>
            )}
            {stage >= stages.indexOf('CONFIRMED') && (
              <p className="mb-4">
                <Link className="text-link" to={`/deliveries?orderId=${order.id}`}>
                  Sprawdź lub zmień terminy dostaw
                </Link>
              </p>
            )}
            <Link className="customer-action text-link" to="/meal-plan">
              Zaplanuj nowy zakup
            </Link>
          </div>
          <div className="order-workspace">
            <section className="order-panel">
              <h2>Historia statusów</h2>
              <ol className="order-timeline">
                {[...history.data]
                  .sort((a, b) => a.sequence - b.sequence)
                  .map((entry) => (
                    <li key={entry.id}>
                      <span className="timeline-dot" aria-hidden="true" />
                      <div>
                        <h3>{orderStatusLabels[entry.to]}</h3>
                        <time dateTime={entry.createdAt}>{timestamp(entry.createdAt)}</time>
                        {entry.reason && <p>{entry.reason}</p>}
                      </div>
                    </li>
                  ))}
              </ol>
            </section>
            <section className="order-panel">
              <h2>Zapisane posiłki</h2>
              {order.days.map((day) => (
                <details className="ordered-day" key={day.date}>
                  <summary>
                    {date(day.date)} · {pln(day.totalPln)}
                  </summary>
                  <ul>
                    {day.items.map((item) => (
                      <li key={item.id}>
                        <span>
                          {categoryLabels[item.slot as keyof typeof categoryLabels] ?? item.slot}:{' '}
                          {item.mealName}
                        </span>
                        <strong>{pln(item.unitPricePln * item.quantity)}</strong>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </section>
          </div>
        </>
      )}
    </CustomerPage>
  );
}
