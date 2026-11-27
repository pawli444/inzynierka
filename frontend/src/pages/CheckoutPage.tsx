import { ListSkeleton } from '../components/ListSkeleton';
import { CustomerPage } from '../components/CustomerPage';
import { ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  discountCodeSchema,
  MAX_ORDER_TOTAL_PLN,
  MIN_PAYABLE_TOTAL_PLN,
} from '@nutriplan/contracts';
import axios from 'axios';
import { getPlanBundle } from '../api/meal-plans';
import {
  getAddresses,
  addAddress,
  addressInputSchema,
  createOrder,
  getOrder,
  getCheckoutOptions,
  openCheckout,
  loadCheckoutAttempt,
  storeCheckoutAttempt,
  validateDiscount,
  type AddressInput,
} from '../api/checkout';
import { parsePln } from '../lib/money-input';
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
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const planId = params.get('mealPlanId') ?? '',
    orderId = params.get('orderId') ?? '';
  const acceptedHere =
    !!orderId &&
    !!user &&
    location.state?.termsFor === orderId &&
    location.state?.acceptedBy === user.id;
  const [attempt, setAttempt] = useState(() =>
    user ? loadCheckoutAttempt(user.id, planId) : null,
  );
  const activeOrderId = orderId || attempt?.orderId || '';
  const validPlan = z.uuid().safeParse(planId).success,
    validOrder = z.uuid().safeParse(activeOrderId).success;
  const [addressId, setAddressId] = useState(attempt?.addressId ?? ''),
    [terms, setTerms] = useState(acceptedHere),
    [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [weekly, setWeekly] = useState(false);
  const [limit, setLimit] = useState('');
  const [consent, setConsent] = useState(false);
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
  const options = useQuery({
    queryKey: ['checkout-options', user?.id, activeOrderId],
    queryFn: ({ signal }) => getCheckoutOptions(activeOrderId, signal),
    enabled: validOrder && order.data?.status === 'PENDING_PAYMENT',
    retry: false,
    staleTime: 0,
  });
  const maxWeekly = parsePln(limit);
  const validWeeklyLimit = maxWeekly >= MIN_PAYABLE_TOTAL_PLN && maxWeekly <= MAX_ORDER_TOTAL_PLN;
  const weeklyReady = !weekly || (consent && validWeeklyLimit);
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
    onSuccess: (result) =>
      setParams(
        { orderId: result.id },
        {
          replace: true,
          state: { termsFor: result.id, acceptedBy: user?.id },
        },
      ),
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
      const checkout = options.data;
      if (!checkout || checkout.eligibility === 'UNAVAILABLE' || options.isError)
        throw new Error('Payment options unavailable');
      if (!checkout.started && weekly && (checkout.eligibility !== 'AVAILABLE' || !weeklyReady))
        throw new Error('Missing recurring consent');
      const recurring = checkout.started
        ? (checkout.recurringConsent ?? undefined)
        : weekly
          ? { termsVersion: 'weekly-v1' as const, accepted: true as const, maxTotalPln: maxWeekly }
          : undefined;
      const result = await openCheckout(order.data.id, recurring);
      if (result.amountPln !== order.data.totalPln) throw new Error('Checkout amount mismatch');
      window.location.assign(result.url);
    },
    onError: () => options.refetch(),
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
  const termsField = (
    <div className="my-4 space-y-2">
      <details>
        <summary>Regulamin wersji demonstracyjnej</summary>
        <p>
          NutriPlan jest prototypem projektu inżynierskiego. Płatności Stripe są testowe i nie
          powodują rzeczywistego obciążenia karty. Zamówienie obejmuje 7 kolejnych dni po 5
          posiłków. Daty, adres i ceny zostają zapisane przy utworzeniu zamówienia. Pierwsza dostawa
          wymaga co najmniej 48 godzin wyprzedzenia. Wersja demonstracyjna nie realizuje dostaw.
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
  );
  return (
    <CustomerPage
      title="Podsumowanie zamówienia"
      description={
        validOrder
          ? 'Sprawdź kwotę i wybierz sposób płatności.'
          : 'Sprawdź jadłospis i wybierz adres dostawy.'
      }
      icon={ShoppingBag}
      back={
        validOrder
          ? { to: `/orders/${activeOrderId}`, label: 'Szczegóły zamówienia' }
          : {
              to: validPlan ? `/meal-plan?id=${planId}` : '/meal-plan',
              label: 'Wróć do jadłospisu',
            }
      }
    >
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
          <dl className="customer-facts mb-5">
            <div className="max-sm:col-span-full">
              <dt>Termin</dt>
              <dd>
                {date(bundle.data.plan.weekStart)} -{' '}
                {date(bundle.data.plan.days.find((day) => day.dayOfWeek === 7)!.date)}
              </dd>
            </div>
            <div>
              <dt>Posiłki</dt>
              <dd>35 posiłków na 7 dni</dd>
            </div>
            <div>
              <dt>Wartość jadłospisu</dt>
              <dd>{pln(bundle.data.plan.totalCostPln)}</dd>
            </div>
          </dl>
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
                  disabled={!!attempt || create.isPending || !addresses.data?.length}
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
              {termsField}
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
                {create.isPending ? 'Zapisuję zamówienie…' : 'Dalej do płatności'}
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
            {date(order.data.startDate)} - {date(order.data.endDate)}
          </p>
          <p>
            {order.data.addressSnapshot.street}, {order.data.addressSnapshot.postalCode}{' '}
            {order.data.addressSnapshot.city}
          </p>
          <p>
            Do zapłaty: <strong>{pln(order.data.totalPln)}</strong>
          </p>
          {Boolean(order.data.discountPln) && <p>Rabat {pln(order.data.discountPln!)}</p>}
          <p className="input-hint">Adres został zapisany dla tego zamówienia.</p>
          {order.data.status === 'PENDING_PAYMENT' ? (
            <>
              {options.isPending && <p role="status">Sprawdzam opcje płatności…</p>}
              {options.isError && (
                <p role="alert">
                  Nie udało się wczytać opcji płatności.{' '}
                  <button
                    className="text-link"
                    type="button"
                    onClick={() => void options.refetch()}
                  >
                    Ponów
                  </button>
                </p>
              )}
              {options.data?.started ? (
                <p>
                  {options.data.recurringConsent
                    ? `Rozpoczęto płatność z odnowieniem tygodniowym do ${pln(options.data.recurringConsent.maxTotalPln)}.`
                    : 'Rozpoczęto płatność jednorazową.'}
                </p>
              ) : options.data?.eligibility === 'AVAILABLE' ? (
                <fieldset className="my-4 space-y-2" disabled={pay.isPending}>
                  <legend className="font-semibold">Sposób zamawiania</legend>
                  <label className="checkout-terms">
                    <input
                      type="radio"
                      name="frequency"
                      checked={!weekly}
                      onChange={() => {
                        setWeekly(false);
                        setConsent(false);
                      }}
                    />{' '}
                    Tylko ten tydzień
                  </label>
                  <label className="checkout-terms">
                    <input
                      type="radio"
                      name="frequency"
                      checked={weekly}
                      onChange={() => {
                        setWeekly(true);
                        if (!limit) setLimit((order.data.totalPln / 100).toFixed(2));
                      }}
                    />{' '}
                    Co tydzień w wersji testowej
                  </label>
                  {weekly && (
                    <>
                      <p>
                        Po potwierdzeniu płatności NutriPlan będzie układał kolejne tygodnie z
                        aktualnego menu i profilu. Przed odnowieniem aplikacja wysyła przypomnienie.
                        Odnowieniami zarządzasz w Moich subskrypcjach.
                      </p>
                      <label className="form-field max-w-xs">
                        Limit przyszłego tygodnia (zł)
                        <input
                          inputMode="decimal"
                          value={limit}
                          aria-invalid={!validWeeklyLimit}
                          aria-describedby="weekly-limit-hint"
                          onChange={(event) => {
                            setLimit(event.target.value);
                            setConsent(false);
                          }}
                        />
                      </label>
                      <p id="weekly-limit-hint" className="input-hint">
                        Podaj kwotę od {pln(MIN_PAYABLE_TOTAL_PLN)} do {pln(MAX_ORDER_TOTAL_PLN)}.
                      </p>
                      <label className="checkout-terms">
                        <input
                          type="checkbox"
                          checked={consent}
                          onChange={(event) => setConsent(event.target.checked)}
                        />
                        Zgadzam się na automatyczne testowe płatności kartą za przyszłe tygodnie do
                        podanego limitu.
                      </label>
                    </>
                  )}
                </fieldset>
              ) : options.data?.eligibility === 'MONDAY_REQUIRED' ? (
                <p className="input-hint">
                  Ten tydzień jest jednorazowy. Do subskrypcji potrzebny jest{' '}
                  <Link className="text-link" to="/meal-plan?weekly=1">
                    jadłospis od poniedziałku
                  </Link>
                  .
                </p>
              ) : options.data?.eligibility === 'UNAVAILABLE' ? (
                <p role="status">To zamówienie nie przyjmuje nowych płatności w kasie.</p>
              ) : null}
              {options.data &&
                options.data.eligibility !== 'UNAVAILABLE' &&
                !acceptedHere &&
                termsField}
              {options.data && options.data.eligibility !== 'UNAVAILABLE' && (
                <button
                  className="button primary mt-4"
                  type="button"
                  disabled={
                    pay.isPending ||
                    options.isFetching ||
                    options.isError ||
                    !terms ||
                    (!options.data.started && !weeklyReady)
                  }
                  onClick={() => pay.mutate()}
                >
                  {pay.isPending
                    ? 'Otwieram Stripe…'
                    : options.data.started
                      ? 'Wróć do Stripe'
                      : 'Przejdź do Stripe'}
                </button>
              )}
            </>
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
    </CustomerPage>
  );
}
