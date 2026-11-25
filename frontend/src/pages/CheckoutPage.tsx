import { ListSkeleton } from '../components/ListSkeleton';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { discountCodeSchema } from '@nutriplan/contracts';
import axios from 'axios';
import { getPlanBundle } from '../api/meal-plans';
import {
  getAddresses,
  addAddress,
  addressInputSchema,
  createOrder,
  getOrder,
  openCheckout,
  loadCheckoutAttempt,
  storeCheckoutAttempt,
  validateDiscount,
  type AddressInput,
} from '../api/checkout';
import { pln } from '../api/meals';
import { orderStatusLabels } from '../api/orders';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
const date = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(value));
export function CheckoutPage() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  return (
    <CheckoutContent
      key={`${user?.id}:${params.get('mealPlanId') ?? ''}:${params.get('orderId') ?? ''}`}
    />
  );
}
function CheckoutContent() {
  usePageTitle('Podsumowanie zamówienia');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const planId = params.get('mealPlanId') ?? '',
    orderId = params.get('orderId') ?? '';
  const [attempt, setAttempt] = useState(() =>
    user ? loadCheckoutAttempt(user.id, planId) : null,
  );
  const activeOrderId = orderId || attempt?.orderId || '';
  const validPlan = z.uuid().safeParse(planId).success,
    validOrder = z.uuid().safeParse(activeOrderId).success;
  const [addressId, setAddressId] = useState(attempt?.addressId ?? ''),
    [terms, setTerms] = useState(false),
    [error, setError] = useState('');
  const [code, setCode] = useState('');
  const client = useQueryClient();
  const bundle = useQuery({
    queryKey: ['checkout-plan', user?.id, planId],
    queryFn: ({ signal }) => getPlanBundle(planId, signal),
    enabled: validPlan && !activeOrderId,
    retry: false,
  });
  const addresses = useQuery({
    queryKey: ['addresses', user?.id],
    queryFn: ({ signal }) => getAddresses(signal),
    enabled: validPlan && !activeOrderId,
    retry: false,
  });
  const order = useQuery({
    queryKey: ['checkout-order', user?.id, activeOrderId],
    queryFn: ({ signal }) => getOrder(activeOrderId, signal),
    enabled: validOrder,
    retry: false,
  });
  const selected =
    addressId ||
    addresses.data?.find((address) => address.isDefault)?.id ||
    addresses.data?.[0]?.id ||
    '';
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<AddressInput>({ resolver: zodResolver(addressInputSchema) });
  const add = useMutation({
    mutationFn: addAddress,
    onSuccess: async (address) => {
      await client.invalidateQueries({ queryKey: ['addresses', user?.id] });
      setAddressId(address.id);
      reset();
    },
  });
  const quote = useMutation({
    mutationFn: (code: string) => validateDiscount(planId, code),
  });
  const activeQuote =
    quote.data?.subtotalPln === bundle.data?.plan.totalCostPln ? quote.data : undefined;
  const pendingCode = !!code.trim() && !activeQuote && !attempt;
  const create = useMutation({
    mutationFn: async () => {
      if (!user || !terms || !selected || bundle.data?.plan.status !== 'ACCEPTED')
        throw new Error('Incomplete checkout');
      if (pendingCode || quote.isPending) throw new Error('Discount verification is incomplete');
      const saved = attempt ?? {
        key: crypto.randomUUID(),
        addressId: selected,
        ...(activeQuote
          ? { discount: { code: activeQuote.code, totalPln: activeQuote.totalPln } }
          : {}),
      };
      // Persist BEFORE the request so a reload or lost response can reuse the same key/body.
      storeCheckoutAttempt(user.id, planId, saved);
      setAttempt(saved);
      const result = await createOrder({
        mealPlanId: planId,
        addressId: saved.addressId,
        key: saved.key,
        ...(saved.discount ? { discount: saved.discount } : {}),
      });
      const complete = { ...saved, orderId: result.id };
      storeCheckoutAttempt(user.id, planId, complete);
      setAttempt(complete);
      return result;
    },
    onSuccess: (result) => setParams({ orderId: result.id }, { replace: true }),
    onError: (failure) => {
      // A definitive validation failure cannot have committed an order. Ambiguous
      // network/5xx failures keep the original key and address for a safe replay.
      if (
        user &&
        axios.isAxiosError(failure) &&
        ([400, 404].includes(failure.response?.status ?? 0) ||
          failure.response?.data?.error?.code === 'DISCOUNT_CHANGED')
      ) {
        sessionStorage.removeItem(`checkout:${user.id}:${planId}`);
        setAttempt(null);
        setAddressId('');
        quote.reset();
        void client.invalidateQueries({ queryKey: ['addresses', user.id] });
      }
    },
  });
  const pay = useMutation({
    mutationFn: async () => {
      if (!order.data || order.data.status !== 'PENDING_PAYMENT' || !terms)
        throw new Error('Order is not payable');
      const result = await openCheckout(order.data.id);
      if (result.amountPln !== order.data.totalPln) throw new Error('Checkout amount mismatch');
      window.location.assign(result.url);
    },
  });
  const submit = () => {
    setError('');
    if (!terms) {
      setError('Zaakceptuj regulamin wersji demonstracyjnej.');
      return;
    }
    if (!selected) {
      setError('Wybierz lub dodaj adres dostawy.');
      return;
    }
    create.mutate();
  };
  return (
    <section className="admin-page">
      <span className="eyebrow">Ostatni krok przed płatnością</span>
      <h1>Podsumowanie zamówienia</h1>
      {!validPlan && !validOrder && (
        <p className="error-message" role="alert">
          Wybierz najpierw{' '}
          <Link to="/meal-plan" className="text-link">
            zaakceptowany jadłospis
          </Link>
          .
        </p>
      )}
      {(bundle.isFetching || addresses.isFetching || order.isFetching) && (
        <ListSkeleton label="Wczytuję podsumowanie…" />
      )}
      {(bundle.isError || addresses.isError || order.isError) && (
        <p className="error-message" role="alert">
          Nie udało się potwierdzić danych zamówienia.{' '}
          <button
            className="text-link"
            onClick={() => {
              if (validOrder) void order.refetch();
              else {
                void bundle.refetch();
                void addresses.refetch();
              }
            }}
          >
            Ponów wczytywanie
          </button>
        </p>
      )}
      {bundle.data && !activeOrderId && (
        <div className="order-panel checkout-panel">
          <h2>Zaakceptowany jadłospis</h2>
          <p>
            {date(bundle.data.plan.weekStart)} —{' '}
            {date(bundle.data.plan.days.find((day) => day.dayOfWeek === 7)!.date)}
          </p>
          <p>35 posiłków · 7 dni · {pln(bundle.data.plan.totalCostPln)}</p>
          {bundle.data.plan.status !== 'ACCEPTED' ? (
            <p className="error-message">
              Ten plan nie jest gotowy do zamówienia.{' '}
              <Link to={`/meal-plan?id=${planId}`} className="text-link">
                Wróć do jadłospisu
              </Link>
              .
            </p>
          ) : (
            <>
              <div className="form-field">
                {addresses.isSuccess && !addresses.data.length && (
                  <p>Nie masz jeszcze adresu dostawy. Dodaj go poniżej, aby złożyć zamówienie.</p>
                )}
                <label htmlFor="delivery-address">Adres dostawy</label>
                <select
                  id="delivery-address"
                  disabled={!!attempt || create.isPending}
                  value={selected}
                  onChange={(event) => setAddressId(event.target.value)}
                >
                  <option value="">Wybierz adres</option>
                  {addresses.data?.map((address) => (
                    <option value={address.id} key={address.id}>
                      {address.street}, {address.postalCode} {address.city}
                      {address.isDefault ? ' (domyślny)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              {attempt && (
                <p className="input-hint">
                  Ponowienie zachowa adres i warunki tej samej próby zamówienia.
                </p>
              )}
              {!attempt && (
                <form
                  className="form-field"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const input = discountCodeSchema.safeParse(code);
                    if (!input.success) {
                      setError('Podaj kod rabatowy składający się z 3–32 znaków.');
                      return;
                    }
                    setError('');
                    quote.mutate(input.data);
                  }}
                >
                  <label htmlFor="checkout-discount">Kod rabatowy</label>
                  <input
                    id="checkout-discount"
                    value={code}
                    maxLength={32}
                    disabled={create.isPending || quote.isPending}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setCode(event.target.value);
                      setError('');
                      quote.reset();
                    }}
                  />
                  <button
                    type="submit"
                    className="button secondary"
                    disabled={!code.trim() || create.isPending || quote.isPending}
                  >
                    {quote.isPending ? 'Sprawdzam kod…' : 'Sprawdź kod'}
                  </button>
                  {quote.isError && (
                    <p role="alert" className="error-message">
                      {apiError(quote.error)}
                    </p>
                  )}
                </form>
              )}
              {activeQuote && !attempt && (
                <p role="status">
                  Rabat {pln(activeQuote.discountPln)}. Do zapłaty {pln(activeQuote.totalPln)}.
                </p>
              )}
              {attempt?.discount && (
                <p>Kwota potwierdzona dla tej próby {pln(attempt.discount.totalPln)}.</p>
              )}
              {!attempt && (
                <details>
                  <summary>Dodaj nowy adres</summary>
                  <form
                    noValidate
                    className="address-form"
                    onSubmit={handleSubmit((values) => add.mutate(values))}
                  >
                    <fieldset disabled={add.isPending}>
                      {(
                        [
                          {
                            name: 'street',
                            label: 'Ulica i numer',
                            autocomplete: 'street-address',
                          },
                          {
                            name: 'postalCode',
                            label: 'Kod pocztowy',
                            autocomplete: 'postal-code',
                          },
                          { name: 'city', label: 'Miejscowość', autocomplete: 'address-level2' },
                        ] as const
                      ).map((field) => (
                        <div className="form-field" key={field.name}>
                          <label htmlFor={`address-${field.name}`}>{field.label}</label>
                          <input
                            id={`address-${field.name}`}
                            autoComplete={field.autocomplete}
                            {...register(field.name)}
                            aria-invalid={!!errors[field.name]}
                            aria-describedby={
                              errors[field.name] ? `${field.name}-error` : undefined
                            }
                          />
                          {errors[field.name] && (
                            <p className="field-error" id={`${field.name}-error`}>
                              {errors[field.name]?.message}
                            </p>
                          )}
                        </div>
                      ))}
                      <button className="button secondary" type="submit">
                        {add.isPending ? 'Dodaję adres…' : 'Zapisz adres'}
                      </button>
                    </fieldset>
                    {add.isError && (
                      <p role="alert" className="error-message">
                        {apiError(add.error)}
                      </p>
                    )}
                  </form>
                </details>
              )}
              <button
                type="button"
                className="button primary"
                disabled={
                  create.isPending ||
                  quote.isPending ||
                  pendingCode ||
                  !addresses.data ||
                  addresses.isError
                }
                onClick={submit}
              >
                {create.isPending ? 'Tworzę zamówienie…' : 'Utwórz zamówienie'}
              </button>
            </>
          )}
        </div>
      )}
      {order.data && (
        <div className="order-panel checkout-panel">
          <h2>Zamówienie {order.data.orderNumber}</h2>
          <p className="status-badge">{orderStatusLabels[order.data.status]}</p>
          <p>
            {date(order.data.startDate)} — {date(order.data.endDate)}
          </p>
          <p>
            {order.data.addressSnapshot.street}, {order.data.addressSnapshot.postalCode}{' '}
            {order.data.addressSnapshot.city}
          </p>
          <p>
            Do zapłaty: <strong>{pln(order.data.totalPln)}</strong>
          </p>
          {Boolean(order.data.discountPln) && <p>Rabat {pln(order.data.discountPln!)}</p>}
          <p className="input-hint">
            To zapisane dane zamówienia. Zmiana adresu w profilu nie zmieni tej migawki.
          </p>
          {order.data.status === 'PENDING_PAYMENT' ? (
            <button
              className="button primary"
              disabled={pay.isPending || !terms}
              onClick={() => pay.mutate()}
            >
              {pay.isPending ? 'Otwieram Stripe…' : 'Zapłać w Stripe'}
            </button>
          ) : (
            <p>
              Stan płatności i realizacji sprawdzisz po{' '}
              <Link className="text-link" to={`/orders/success?orderId=${order.data.id}`}>
                przejściu do statusu zamówienia
              </Link>
              .
            </p>
          )}
        </div>
      )}
      {(bundle.data?.plan.status === 'ACCEPTED' || order.data?.status === 'PENDING_PAYMENT') && (
        <div className="order-panel checkout-panel">
          <details>
            <summary>Regulamin wersji demonstracyjnej</summary>
            <p>
              NutriPlan jest prototypem projektu inżynierskiego. Płatności Stripe są testowe i nie
              powodują rzeczywistego obciążenia karty. Zamówienie obejmuje 7 kolejnych dni po 5
              posiłków. Daty, adres i ceny zostają zapisane przy utworzeniu zamówienia. Pierwsza
              dostawa wymaga co najmniej 48 godzin wyprzedzenia. Ta wersja nie udostępnia ręcznego
              anulowania ani rzeczywistych dostaw.
            </p>
          </details>
          <label className="checkout-terms">
            <input
              type="checkbox"
              checked={terms}
              onChange={(event) => setTerms(event.target.checked)}
            />
            Akceptuję regulamin wersji demonstracyjnej
          </label>
        </div>
      )}
      {(error || create.isError || pay.isError) && (
        <p className="error-message" role="alert">
          {error ||
            apiError(
              create.error ?? pay.error,
              'Nie udało się utworzyć zamówienia lub otworzyć płatności. Sprawdź aktualność planu i spróbuj ponownie. Ponowienie zachowa to samo zamówienie.',
            )}{' '}
          {create.isError && (
            <Link className="text-link" to={`/meal-plan?id=${planId}`}>
              Sprawdź jadłospis
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
