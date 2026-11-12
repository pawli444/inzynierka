import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { getOrder, getPayment, openCheckout } from '../api/checkout';
import { orderStatusLabels } from '../api/orders';
import { apiError } from '../api/http';
import { pln } from '../api/meals';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
export function PaymentReturnPage({ cancelledReturn = false }: { cancelledReturn?: boolean }) {
  usePageTitle('Status płatności');
  const [params] = useSearchParams(),
    { user } = useAuth();
  const orderId = params.get('orderId') ?? '';
  const [started] = useState(() => Date.now());
  const valid = z.uuid().safeParse(orderId).success;
  const status = useQuery({
    queryKey: ['payment-return', user?.id, orderId],
    enabled: valid,
    retry: false,
    queryFn: async ({ signal }) => {
      const [order, payment] = await Promise.all([
        getOrder(orderId, signal),
        getPayment(orderId, signal),
      ]);
      if (payment && (payment.amountPln !== order.totalPln || payment.currency !== order.currency))
        throw new Error('Payment amount mismatch');
      return { order, payment };
    },
    refetchInterval: (query) => {
      if (Date.now() - started > 120000) return false;
      if (
        query.state.data &&
        [
          'CONFIRMED',
          'IN_PREPARATION',
          'OUT_FOR_DELIVERY',
          'DELIVERED',
          'CANCELLED',
          'REFUNDED',
        ].includes(query.state.data.order.status)
      )
        return false;
      return 2000;
    },
  });
  const pay = useMutation({
    mutationFn: async () => {
      if (!status.data) throw new Error('Missing status');
      const result = await openCheckout(orderId);
      if (result.amountPln !== status.data.order.totalPln)
        throw new Error('Payment amount mismatch');
      window.location.assign(result.url);
    },
  });
  const data = status.data,
    payment = data?.payment;
  const deadlinePassed =
    !!payment?.sessionExpiresAt && Date.parse(payment.sessionExpiresAt) <= Date.now();
  const canResume =
    data?.order.status === 'PENDING_PAYMENT' &&
    !payment?.requiresReview &&
    (!payment || (payment.status === 'CREATED' && !deadlinePassed));
  return (
    <section className="reading-page">
      <span className="eyebrow">Potwierdzamy dane z serwera</span>
      <h1>Status płatności</h1>
      {!valid && (
        <p className="error-message" role="alert">
          W adresie brakuje poprawnego identyfikatora zamówienia.
        </p>
      )}
      {valid && status.isPending && <p role="status">Sprawdzam płatność i zamówienie…</p>}
      {status.isError && (
        <p className="error-message" role="alert">
          Nie udało się odczytać aktualnego statusu.{' '}
          <button className="text-link" onClick={() => void status.refetch()}>
            Sprawdź ponownie
          </button>
        </p>
      )}
      {data && !status.isError && (
        <div className="order-panel checkout-panel">
          <h2>Zamówienie {data.order.orderNumber}</h2>
          <p className="status-badge">{orderStatusLabels[data.order.status]}</p>
          <p>{pln(data.order.totalPln)}</p>
          {cancelledReturn && data.order.status === 'PENDING_PAYMENT' && (
            <p>
              Powrót ze Stripe nie anuluje zamówienia. Jeśli sesja pozostaje otwarta, możesz wrócić
              do tej samej płatności.
            </p>
          )}
          {payment?.requiresReview ? (
            <p role="status">
              Płatność wymaga ręcznej weryfikacji. Nie ponawiaj jej do wyjaśnienia statusu.
            </p>
          ) : payment?.status === 'SUCCEEDED' ? (
            <p role="status">
              Płatność potwierdzona.
              {data.order.status === 'PENDING_PAYMENT'
                ? ' Czekamy jeszcze na potwierdzenie zamówienia.'
                : data.order.status === 'PAID'
                  ? ' Zamówienie jest opłacone i wymaga potwierdzenia realizacji.'
                  : ''}
            </p>
          ) : payment?.status === 'REFUNDED' ? (
            <p role="status">Serwer potwierdził zwrot płatności.</p>
          ) : payment?.status === 'EXPIRED' ? (
            <p role="status">
              Sesja płatności wygasła.
              {data.order.status === 'PENDING_PAYMENT'
                ? ' Czekamy na aktualizację statusu zamówienia.'
                : ''}
            </p>
          ) : deadlinePassed ? (
            <p role="status">
              Minął termin sesji. Czekamy na potwierdzenie jej wyniku przez serwer; sam upływ czasu
              nie oznacza anulowania zamówienia.
            </p>
          ) : payment?.status === 'PROCESSING' ? (
            <p role="status">Płatność jest przetwarzana. Nie rozpoczynaj kolejnej próby.</p>
          ) : (
            <p role="status">
              Nie mamy jeszcze potwierdzenia wpłaty. Stan odświeżamy automatycznie przez maksymalnie
              dwie minuty; później użyj przycisku poniżej.
            </p>
          )}
          {canResume && (
            <button
              className="button primary"
              disabled={pay.isPending || status.isFetching}
              onClick={() => pay.mutate()}
            >
              {pay.isPending ? 'Otwieram Stripe…' : 'Wróć do płatności w Stripe'}
            </button>
          )}
          <button
            className="button secondary"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            {status.isFetching ? 'Sprawdzam…' : 'Odśwież status'}
          </button>
          {pay.isError && (
            <p className="error-message" role="alert">
              {apiError(
                pay.error,
                'Nie udało się otworzyć sesji. Odśwież status i spróbuj ponownie.',
              )}
            </p>
          )}
        </div>
      )}
      <p>
        <Link className="text-link" to={`/orders/${orderId}`}>
          Szczegóły zamówienia
        </Link>
        {' · '}
        <Link className="text-link" to="/meal-plan">
          Wróć do jadłospisu
        </Link>
      </p>
    </section>
  );
}
