import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronDown, CreditCard, RefreshCw } from 'lucide-react';
import {
  listPayments,
  listSubscriptions,
  paymentStatus,
  updateSubscription,
  type Subscription,
  type SubscriptionAction,
} from '../api/billing';
import { apiError } from '../api/http';
import { pln } from '../api/meals';
import { ModalDialog } from '../components/ModalDialog';
import { CustomerEmpty, CustomerPage, CustomerStatus } from '../components/CustomerPage';
import { ListSkeleton } from '../components/ListSkeleton';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const paymentLabels: Record<(typeof paymentStatus.options)[number], string> = {
  CREATED: 'Utworzona',
  PROCESSING: 'Przetwarzana',
  SUCCEEDED: 'Opłacona',
  EXPIRED: 'Wygasła',
  FAILED: 'Nieudana',
  REFUNDED: 'Zwrócona',
};
const subscriptionLabels: Record<Subscription['status'], string> = {
  ACTIVE: 'Aktywna',
  PAUSED: 'Wstrzymana',
  CANCELLED: 'Zakończona',
};
const dateTime = new Intl.DateTimeFormat('pl-PL', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Warsaw',
});
const calendarDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeZone: 'UTC' });

function Pages({
  page,
  total,
  setPage,
}: {
  page: number;
  total: number;
  setPage: (page: number) => void;
}) {
  if (page === 1 && total < 2) return null;
  return (
    <nav className="menu-pagination" aria-label="Strony listy">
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
        disabled={page >= total}
        onClick={() => setPage(page + 1)}
      >
        Następna
      </button>
    </nav>
  );
}

export function PaymentsPage() {
  usePageTitle('Moje płatności');
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<(typeof paymentStatus.options)[number]>();
  const query = useQuery({
    queryKey: ['customer-payments', user?.id, page, status],
    queryFn: ({ signal }) => listPayments(page, status, signal),
  });
  return (
    <CustomerPage
      title="Moje płatności"
      description="Sprawdź wpłaty, zwroty i powiązane zamówienia."
      icon={CreditCard}
    >
      <div className="customer-list-heading">
        <h2>Historia płatności</h2>
        <div className="form-field customer-filter">
          <label htmlFor="payment-status-filter">Status płatności</label>
          <select
            id="payment-status-filter"
            value={status ?? ''}
            onChange={(event) => {
              setStatus(paymentStatus.safeParse(event.target.value).data);
              setPage(1);
            }}
          >
            <option value="">Wszystkie</option>
            {paymentStatus.options.map((status) => (
              <option key={status} value={status}>
                {paymentLabels[status]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {query.isPending && <ListSkeleton label="Wczytuję płatności…" />}
      {query.isError && (
        <p className="error-message" role="alert">
          Nie udało się wczytać płatności.{' '}
          <button className="text-link" type="button" onClick={() => void query.refetch()}>
            Ponów
          </button>
        </p>
      )}
      {query.data?.data.length === 0 && (
        <CustomerEmpty
          title={status ? 'Brak płatności dla wybranego filtra.' : 'Brak płatności'}
          icon={CreditCard}
        >
          {status ? (
            <button
              className="button secondary"
              type="button"
              onClick={() => {
                setStatus(undefined);
                setPage(1);
              }}
            >
              Pokaż wszystkie płatności
            </button>
          ) : (
            <Link className="button secondary" to="/orders">
              Zobacz zamówienia
            </Link>
          )}
        </CustomerEmpty>
      )}
      {!!query.data?.data.length && (
        <ul className="customer-cards customer-cards-grid">
          {query.data.data.map((payment) => (
            <li className="customer-card" key={payment.id}>
              <div className="customer-card-top">
                <h3>{pln(payment.amountPln)}</h3>
                <CustomerStatus
                  tone={
                    payment.status === 'SUCCEEDED'
                      ? 'positive'
                      : payment.status === 'FAILED' || payment.status === 'EXPIRED'
                        ? 'problem'
                        : payment.status === 'PROCESSING'
                          ? 'pending'
                          : 'neutral'
                  }
                >
                  {paymentLabels[payment.status]}
                </CustomerStatus>
              </div>
              <time className="account-muted" dateTime={payment.createdAt}>
                {dateTime.format(new Date(payment.createdAt))}
              </time>
              {payment.requiresReview && (
                <p className="customer-note">Wymaga sprawdzenia przez obsługę.</p>
              )}
              <Link
                className="text-link customer-action self-start"
                to={`/orders/${payment.orderId}`}
              >
                Zobacz zamówienie
              </Link>
            </li>
          ))}
        </ul>
      )}
      {query.data && <Pages page={page} total={query.data.meta.totalPages} setPage={setPage} />}
    </CustomerPage>
  );
}

export function SubscriptionsPage() {
  usePageTitle('Moje subskrypcje');
  const { user } = useAuth();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{ id: string; action: SubscriptionAction }>();
  const [notice, setNotice] = useState('');
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice) feedback.current?.focus();
  }, [notice]);
  const key = ['customer-subscriptions', user?.id];
  const query = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => listSubscriptions(page, signal),
  });
  const update = useMutation({
    mutationFn: updateSubscription,
    onSuccess: async (subscription) => {
      client.setQueryData<Awaited<ReturnType<typeof listSubscriptions>>>(
        [...key, page],
        (previous) =>
          previous && {
            ...previous,
            data: previous.data.map((entry) =>
              entry.id === subscription.id ? subscription : entry,
            ),
          },
      );
      setNotice(
        subscription.status === 'PAUSED'
          ? 'Subskrypcja została wstrzymana.'
          : 'Subskrypcja została zakończona.',
      );
      setSelected(undefined);
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const choose = (id: string, action: SubscriptionAction) => {
    update.reset();
    setNotice('');
    setSelected({ id, action });
  };
  const close = () => {
    setSelected(undefined);
    update.reset();
  };
  const pause = selected?.action === 'pause';
  return (
    <CustomerPage
      title="Moje subskrypcje"
      description="Sprawdź termin odnowienia i limit wydatków na kolejny tydzień."
      icon={RefreshCw}
    >
      <div className="customer-split">
        <section aria-labelledby="subscription-list-heading">
          <h2 id="subscription-list-heading" className="sr-only">
            Twoje subskrypcje
          </h2>
          {notice && (
            <p ref={feedback} tabIndex={-1} className="success-message" role="status">
              {notice}
            </p>
          )}
          {query.isPending && <ListSkeleton label="Wczytuję subskrypcje…" rows={2} />}
          {query.isError && (
            <p className="error-message" role="alert">
              Nie udało się wczytać subskrypcji.{' '}
              <button className="text-link" type="button" onClick={() => void query.refetch()}>
                Ponów
              </button>
            </p>
          )}
          {query.data?.data.length === 0 && (
            <CustomerEmpty title="Nie masz jeszcze subskrypcji" icon={CalendarDays}>
              <p>Zaplanuj tydzień i wybierz zamawianie co tydzień podczas składania zamówienia.</p>
              <Link className="button primary" to="/meal-plan?weekly=1">
                Zaplanuj tydzień od poniedziałku
              </Link>
            </CustomerEmpty>
          )}
          {!!query.data?.data.length && (
            <ul className="customer-cards">
              {query.data.data.map((subscription) => (
                <li key={subscription.id} className="customer-card">
                  <div className="customer-card-top">
                    <h3>Jadłospis tygodniowy</h3>
                    <CustomerStatus
                      tone={
                        subscription.status === 'ACTIVE'
                          ? 'positive'
                          : subscription.status === 'PAUSED'
                            ? 'pending'
                            : 'neutral'
                      }
                    >
                      {subscriptionLabels[subscription.status]}
                    </CustomerStatus>
                  </div>
                  <dl className="customer-facts">
                    <div>
                      <dt>Limit tygodniowy</dt>
                      <dd>{pln(subscription.maxTotalPln)}</dd>
                    </div>
                    {subscription.status === 'ACTIVE' && (
                      <>
                        <div>
                          <dt>Planowane odnowienie</dt>
                          <dd>
                            <time dateTime={subscription.nextRenewalAt}>
                              {dateTime.format(new Date(subscription.nextRenewalAt))}
                            </time>
                          </dd>
                        </div>
                        <div className="max-sm:col-span-full">
                          <dt>Początek kolejnego jadłospisu</dt>
                          <dd>
                            <time dateTime={subscription.nextWeekStart}>
                              {calendarDate.format(new Date(subscription.nextWeekStart))}
                            </time>
                          </dd>
                        </div>
                      </>
                    )}
                  </dl>
                  <div className="customer-card-actions">
                    <Link
                      className="text-link customer-action"
                      to={`/orders/${subscription.initialOrderId}`}
                    >
                      Pierwsze zamówienie
                    </Link>
                    {subscription.status !== 'CANCELLED' && (
                      <div className="customer-card-controls">
                        {subscription.status === 'ACTIVE' && (
                          <button
                            className="button secondary customer-small-button"
                            type="button"
                            disabled={update.isPending}
                            onClick={() => choose(subscription.id, 'pause')}
                          >
                            Wstrzymaj
                          </button>
                        )}
                        <button
                          className="customer-action text-link"
                          type="button"
                          disabled={update.isPending}
                          onClick={() => choose(subscription.id, 'cancel')}
                        >
                          Zakończ
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {query.data && <Pages page={page} total={query.data.meta.totalPages} setPage={setPage} />}
        </section>
        <details className="customer-help">
          <summary>
            Jak działa odnowienie?
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <ol>
            <li>
              Wybierz tydzień od poniedziałku. W kasie ustaw zamawianie co tydzień i limit wydatków.
            </li>
            <li>
              Po potwierdzeniu pierwszej testowej płatności zobaczysz subskrypcję na tej stronie.
            </li>
            <li>
              Aplikacja ułoży następny jadłospis z aktualnego menu i wyśle przypomnienie przed
              odnowieniem.
            </li>
          </ol>
        </details>
      </div>
      {selected && (
        <ModalDialog titleId="subscription-action-title" close={close} busy={update.isPending}>
          <h2 id="subscription-action-title">
            {pause ? 'Wstrzymać subskrypcję?' : 'Zakończyć subskrypcję?'}
          </h2>
          <p>
            Ta akcja zatrzyma przyszłe odnowienia. Dotychczasowe zamówienia zachowają swoje statusy.
          </p>
          {update.isError && (
            <p className="error-message" role="alert">
              {apiError(update.error)}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              className="button secondary"
              type="button"
              onClick={close}
              disabled={update.isPending}
            >
              Wróć
            </button>
            <button
              className="button primary"
              type="button"
              disabled={update.isPending}
              onClick={() => update.mutate(selected)}
            >
              {pause ? 'Wstrzymaj subskrypcję' : 'Zakończ subskrypcję'}
            </button>
          </div>
        </ModalDialog>
      )}
    </CustomerPage>
  );
}
