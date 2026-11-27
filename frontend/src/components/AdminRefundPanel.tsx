import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { apiError } from '../api/http';
import {
  getAdminPayment,
  refundPayment,
  refundRequestSchema,
  type RefundRequest,
} from '../api/admin-payments';
import { pln } from '../api/meals';
import { parsePln } from '../lib/money-input';
import { ModalDialog } from './ModalDialog';

const refundLabels = {
  REQUESTED: 'Przyjęty do realizacji',
  PENDING: 'Oczekuje na potwierdzenie',
  SUCCEEDED: 'Potwierdzony',
  FAILED: 'Nieudany',
  CANCELED: 'Anulowany',
};

function readRequest(key: string) {
  try {
    const request = refundRequestSchema.safeParse(
      JSON.parse(sessionStorage.getItem(key) ?? 'null'),
    );
    return request.success ? request.data : null;
  } catch {
    return null;
  }
}

export function AdminRefundPanel({
  orderId,
  adminId,
  cancellationPending,
}: {
  orderId: string;
  adminId: string;
  cancellationPending: boolean;
}) {
  const client = useQueryClient();
  const storageKey = `nutriplan:refund:${adminId}:${orderId}`;
  const [retry, setRetry] = useState<RefundRequest | null>(() => readRequest(storageKey));
  const [confirmation, setConfirmation] = useState<RefundRequest | null>(null);
  const [full, setFull] = useState(true);
  const [amount, setAmount] = useState('');
  const [validation, setValidation] = useState('');
  const queryKey = ['admin-payment', adminId, orderId];
  const payment = useQuery({
    queryKey,
    queryFn: ({ signal }) => getAdminPayment(orderId, signal),
    retry: false,
    refetchInterval: (query) => (query.state.data?.hasPendingRefund ? 15000 : false),
  });
  function persist(request: RefundRequest | null) {
    setRetry(request);
    try {
      if (request) sessionStorage.setItem(storageKey, JSON.stringify(request));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // The current view still retains the key if session storage is unavailable.
    }
  }
  const refund = useMutation({
    mutationFn: refundPayment,
    onSuccess: async () => {
      persist(null);
      setConfirmation(null);
      setAmount('');
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: ['orders', 'history', adminId, orderId] }),
        client.invalidateQueries({ queryKey: ['admin-orders', adminId] }),
        client.invalidateQueries({ queryKey: ['admin-order-stats', adminId] }),
      ]);
    },
    onError: async (error) => {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 400 || status === 404 || status === 409) persist(null);
      setConfirmation(null);
      await client.invalidateQueries({ queryKey });
    },
  });
  const data = payment.data;
  const lastRefund = data?.refunds.find(({ id }) => id === refund.data?.id) ?? refund.data;
  const canRefund = !!data?.availableRefundPln && !data.hasPendingRefund && !cancellationPending;
  const openConfirmation = (event: FormEvent) => {
    event.preventDefault();
    if (!data || payment.isError || refund.isPending || retry || !canRefund) return;
    const cents = parsePln(amount);
    if (!full && !(cents > 0 && cents <= data.availableRefundPln)) {
      setValidation('Podaj dodatnią kwotę do wysokości dostępnego salda.');
      return;
    }
    setValidation('');
    refund.reset();
    setConfirmation({
      key: crypto.randomUUID(),
      body: full ? { full: true } : { amountPln: cents },
    });
  };
  const submit = (request: RefundRequest) => {
    if (!data || refund.isPending || payment.isError || cancellationPending) return;
    if (!retry && !canRefund) return;
    persist(request);
    refund.mutate({ id: data.id, request });
  };
  const missing = axios.isAxiosError(payment.error) && payment.error.response?.status === 404;
  return (
    <section className="order-panel checkout-panel" aria-labelledby="admin-refund-heading">
      <h2 id="admin-refund-heading">Zwroty płatności</h2>
      <button
        className="text-link"
        disabled={payment.isFetching}
        onClick={() => void payment.refetch()}
      >
        Odśwież płatność
      </button>
      {payment.isPending && <p role="status">Wczytuję płatność…</p>}
      {payment.isError && (
        <p role={missing ? undefined : 'alert'}>
          {missing ? 'To zamówienie nie ma jeszcze płatności.' : apiError(payment.error)}
        </p>
      )}
      {data && (
        <>
          <p>
            Kwota płatności {pln(data.amountPln)} · Dostępne do zwrotu{' '}
            {pln(data.availableRefundPln)}
          </p>
          {data.requiresReview && <p className="notice">Płatność wymaga uzgodnienia ze Stripe.</p>}
          {data.hasPendingRefund && (
            <p role="status">Zwrot jest w toku. Status aktualizuje się automatycznie.</p>
          )}
          {data.refunds.length > 0 && (
            <ul className="admin-delivery-list" aria-label="Ostatnie zwroty">
              {data.refunds.map((item) => (
                <li key={item.id}>
                  <strong>
                    {pln(item.amountPln)} · {refundLabels[item.status]}
                  </strong>
                  <time dateTime={item.createdAt}>
                    {new Date(item.createdAt).toLocaleString('pl-PL')}
                  </time>
                </li>
              ))}
            </ul>
          )}
          {refund.isError && (
            <p role="alert" className="error-message">
              {apiError(refund.error)}
            </p>
          )}
          {lastRefund && (
            <p role="status" className="notice">
              Zwrot {pln(lastRefund.amountPln)} · {refundLabels[lastRefund.status]}
            </p>
          )}
          {retry ? (
            <button
              className="button secondary"
              disabled={refund.isPending || payment.isError || cancellationPending}
              onClick={() => submit(retry)}
            >
              {refund.isPending ? 'Wysyłam…' : 'Ponów to samo żądanie zwrotu'}
            </button>
          ) : (
            canRefund &&
            !payment.isError && (
              <form onSubmit={openConfirmation}>
                <div className="form-row">
                  <div className="form-field">
                    <label htmlFor="refund-type">Rodzaj zwrotu</label>
                    <select
                      id="refund-type"
                      value={full ? 'full' : 'partial'}
                      onChange={(event) => setFull(event.target.value === 'full')}
                    >
                      <option value="full">Pełny zwrot pozostałej kwoty</option>
                      <option value="partial">Zwrot częściowy</option>
                    </select>
                  </div>
                  {!full && (
                    <div className="form-field">
                      <label htmlFor="refund-amount">Kwota (zł)</label>
                      <input
                        id="refund-amount"
                        inputMode="decimal"
                        required
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                      />
                    </div>
                  )}
                </div>
                {validation && (
                  <p role="alert" className="error-message">
                    {validation}
                  </p>
                )}
                <button className="button secondary" type="submit" disabled={refund.isPending}>
                  Przygotuj zwrot
                </button>
              </form>
            )
          )}
          {confirmation && (
            <ModalDialog
              titleId="refund-confirm"
              busy={refund.isPending}
              close={() => setConfirmation(null)}
            >
              <h2 id="refund-confirm">Potwierdź zwrot</h2>
              <p>
                {'full' in confirmation.body
                  ? 'Zlecisz zwrot całej pozostałej kwoty.'
                  : `Zlecisz zwrot ${pln(confirmation.body.amountPln)}.`}
              </p>
              <div className="form-actions">
                <button
                  className="button secondary"
                  disabled={refund.isPending}
                  onClick={() => setConfirmation(null)}
                >
                  Wróć
                </button>
                <button
                  className="button primary"
                  disabled={refund.isPending || !canRefund || payment.isError}
                  onClick={() => submit(confirmation)}
                >
                  Zleć zwrot
                </button>
              </div>
            </ModalDialog>
          )}
        </>
      )}
    </section>
  );
}
