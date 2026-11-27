import { ListSkeleton } from '../components/ListSkeleton';
import { lazy, Suspense, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { routeAlgorithmSchema, type RouteAlgorithm } from '@nutriplan/contracts';
import {
  getCouriers,
  getDailyDeliveries,
  generateCourierRoute,
  compareRouteMap,
  allocateCourierRoutes,
} from '../api/routes';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { RouteSummary } from '../components/RouteSummary';
import { CourierProfileEditor } from '../components/CourierProfileEditor';
import { routeAlgorithmLabels as algorithmLabels } from '../lib/route-algorithm-labels';
const RouteMap = lazy(() => import('../components/RouteMap'));

export function AdminRoutesPage() {
  usePageTitle('Planowanie dostaw');
  const { user } = useAuth(),
    client = useQueryClient();
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10)),
    [courierId, setCourierId] = useState(''),
    [departureTime, setDepartureTime] = useState('06:00'),
    [algorithm, setAlgorithm] = useState<RouteAlgorithm>('NEAREST_NEIGHBOR'),
    [inputError, setInputError] = useState('');
  const [mode, setMode] = useState<'single' | 'multiple'>('single');
  const [selectedCouriers, setSelectedCouriers] = useState<string[]>([]);
  const [settings, setSettings] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState('');
  const couriers = useQuery({
    queryKey: ['couriers', user?.id],
    queryFn: ({ signal }) => getCouriers(signal),
    retry: false,
  });
  const dateValid = z.iso.date().safeParse(date).success;
  const deliveries = useQuery({
    queryKey: ['admin-deliveries', user?.id, date],
    queryFn: ({ signal }) => getDailyDeliveries(date, signal),
    enabled: dateValid,
    retry: false,
    refetchInterval: 15000,
  });
  const generate = useMutation({
    mutationFn: generateCourierRoute,
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin-deliveries', user?.id] }),
  });
  const allocate = useMutation({
    mutationFn: allocateCourierRoutes,
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin-deliveries', user?.id] }),
  });
  const planning = allocate.isPending || generate.isPending;
  const latestSelected = selectedCouriers.filter((id) =>
    couriers.data?.some((courier) => courier.id === id),
  );
  const compare = useMutation({ mutationFn: (day: string) => compareRouteMap(day) });
  const selected = courierId || couriers.data?.[0]?.id || '',
    ready =
      deliveries.data?.filter(
        (delivery) => delivery.status === 'SCHEDULED' && delivery.geocodingStatus === 'VERIFIED',
      ).length ?? 0;
  return (
    <section className="admin-page">
      <span className="eyebrow">Obsługa dostaw</span>
      <h1>Zaplanuj trasę kuriera</h1>
      <p className="input-hint">
        Najpierw zamówienia muszą być potwierdzone. Przed wyjazdem ustaw je w obsłudze zamówień jako
        „W przygotowaniu”, a następnie „W dostawie”.{' '}
        <Link className="text-link" to="/admin/orders/status">
          Obsługa statusów
        </Link>
        .
      </p>
      <div className="form-actions">
        <button
          className="button secondary"
          disabled={!couriers.data?.length || planning}
          onClick={() => {
            setSettingsNotice('');
            setSettings(true);
          }}
        >
          Ustawienia kurierów
        </button>
      </div>
      {settingsNotice && (
        <p role="status" className="success-message">
          {settingsNotice}
        </p>
      )}
      {settings && user && couriers.data?.length ? (
        <CourierProfileEditor
          adminId={user.id}
          couriers={couriers.data}
          close={() => setSettings(false)}
          saved={() => {
            setSettings(false);
            setSettingsNotice('Zapisano ustawienia kuriera.');
          }}
        />
      ) : null}
      <form
        className="order-panel"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (planning || !ready) return;
          if (!dateValid || date < new Date().toISOString().slice(0, 10)) {
            setInputError('Wybierz dzisiejszy lub przyszły dzień.');
            return;
          }
          if (mode === 'multiple') {
            if (latestSelected.length < 2 || latestSelected.length > 5) {
              setInputError('Wybierz od 2 do 5 aktywnych kurierów.');
              return;
            }
            setInputError('');
            allocate.mutate({ date, courierIds: latestSelected, algorithm });
            return;
          }
          if (
            !z.uuid().safeParse(selected).success ||
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(departureTime)
          ) {
            setInputError('Wybierz dzień, aktywnego kuriera i poprawną godzinę UTC.');
            return;
          }
          setInputError('');
          generate.mutate({ date, courierId: selected, departureTime, algorithm });
        }}
      >
        <label className="form-field">
          Tryb planowania
          <select
            value={mode}
            disabled={planning}
            onChange={(event) => {
              setMode(event.target.value === 'multiple' ? 'multiple' : 'single');
              setInputError('');
              generate.reset();
              allocate.reset();
            }}
          >
            <option value="single">Jedna trasa</option>
            <option value="multiple">Przydział wielu tras</option>
          </select>
        </label>
        <div className="form-row">
          <div className="form-field">
            <label htmlFor="route-date">Dzień dostaw (UTC)</label>
            <input
              id="route-date"
              type="date"
              value={date}
              disabled={planning}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(event) => {
                setDate(event.target.value);
                generate.reset();
                allocate.reset();
                compare.reset();
              }}
            />
          </div>
          {mode === 'single' && (
            <div className="form-field">
              <label htmlFor="route-time">Planowany wyjazd (UTC)</label>
              <input
                id="route-time"
                type="time"
                value={departureTime}
                disabled={planning}
                onChange={(event) => setDepartureTime(event.target.value)}
              />
            </div>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="route-algorithm">Algorytm</label>
          <select
            id="route-algorithm"
            value={algorithm}
            disabled={planning}
            onChange={(event) => setAlgorithm(routeAlgorithmSchema.parse(event.target.value))}
          >
            {routeAlgorithmSchema.options.map((value) => (
              <option key={value} value={value}>
                {algorithmLabels[value]}
              </option>
            ))}
          </select>
        </div>
        {mode === 'single' ? (
          <div className="form-field">
            <label htmlFor="route-courier">Kurier</label>
            <select
              id="route-courier"
              value={selected}
              disabled={planning}
              onChange={(event) => setCourierId(event.target.value)}
            >
              <option value="">Wybierz kuriera</option>
              {couriers.data?.map((courier) => (
                <option key={courier.id} value={courier.id}>
                  {courier.firstName} {courier.lastName}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <fieldset disabled={planning}>
            <legend>Kurierzy do przydziału (2–5)</legend>
            <p className="input-hint">
              Każdy wybrany kurier musi mieć zapisane ustawienia. Godziny wyjazdu wynikają z jego
              zmiany.
            </p>
            <div className="form-row">
              {couriers.data?.map((courier) => (
                <label key={courier.id}>
                  <input
                    type="checkbox"
                    checked={latestSelected.includes(courier.id)}
                    disabled={latestSelected.length >= 5 && !latestSelected.includes(courier.id)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedCouriers((ids) =>
                        checked
                          ? [...latestSelected, courier.id]
                          : ids.filter((id) => id !== courier.id),
                      );
                    }}
                  />{' '}
                  {courier.firstName} {courier.lastName}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p>Gotowe do przypisania: {ready} dostaw.</p>
        <button
          className="button primary"
          type="submit"
          disabled={
            planning || !ready || (mode === 'single' ? !selected : latestSelected.length < 2)
          }
        >
          {mode === 'single'
            ? generate.isPending
              ? 'Wyznaczam trasę…'
              : 'Wygeneruj trasę'
            : allocate.isPending
              ? 'Przydzielam dostawy…'
              : 'Przydziel trasy'}
        </button>{' '}
        <button
          className="button secondary"
          type="button"
          disabled={planning || compare.isPending || !ready || !dateValid}
          onClick={() => compare.mutate(date)}
        >
          {compare.isPending ? 'Porównuję…' : 'Porównaj NN i 2-opt'}
        </button>
        {inputError && (
          <p className="error-message" role="alert">
            {inputError}
          </p>
        )}
      </form>
      {compare.isError && (
        <p role="alert">{apiError(compare.error, 'Nie udało się porównać tras.')}</p>
      )}
      {compare.data && (
        <section className="order-panel checkout-panel">
          <h2>Porównanie tras</h2>
          <Suspense fallback={<p role="status">Wczytuję mapę…</p>}>
            <RouteMap data={compare.data} />
          </Suspense>
        </section>
      )}
      {!dateValid && (
        <p className="error-message" role="alert">
          Wybierz poprawny dzień dostaw.
        </p>
      )}
      {(couriers.isPending || (dateValid && deliveries.isPending)) && (
        <ListSkeleton label="Wczytuję dane dostaw i kurierów…" />
      )}
      {(couriers.isError || deliveries.isError || generate.isError) && (
        <p className="error-message" role="alert">
          {apiError(
            generate.error ?? deliveries.error ?? couriers.error,
            'Nie udało się zaplanować trasy. Sprawdź datę, dostępność kuriera i geokodowanie adresów.',
          )}{' '}
          <button
            className="text-link"
            onClick={() => {
              void couriers.refetch();
              void deliveries.refetch();
            }}
          >
            Odśwież dane
          </button>
        </p>
      )}
      {couriers.isSuccess && !couriers.data.length && (
        <p className="order-panel">
          Brak aktywnych kont kurierów. Przed planowaniem potrzebne jest konto kuriera.
        </p>
      )}
      {generate.data && (
        <div className="order-panel checkout-panel" role="status">
          <h2>Trasa zapisana</h2>
          <RouteSummary data={generate.data} />
          {generate.data.route.algorithm && <p>{algorithmLabels[generate.data.route.algorithm]}</p>}
          <p>
            Przystanków: {generate.data.stops.length}. Kurier zobaczy tę trasę w swoim panelu w dniu
            realizacji.
          </p>
        </div>
      )}
      {allocate.isError && (
        <p role="alert" className="error-message">
          {apiError(
            allocate.error,
            'Nie udało się przydzielić tras. Sprawdź ustawienia wybranych kurierów i dostępne dostawy.',
          )}
        </p>
      )}
      {allocate.data && (
        <section className="order-panel checkout-panel">
          <h2>Zapisane trasy</h2>
          <p role="status">Przydzielono {allocate.data.length} tras.</p>
          <ul className="admin-delivery-list">
            {allocate.data.map((item) => {
              const courier = couriers.data?.find(({ id }) => id === item.route.courierId);
              return (
                <li key={item.route.id}>
                  <h3>
                    {courier ? `${courier.firstName} ${courier.lastName}` : item.route.courierId}
                  </h3>
                  <p>
                    {item.stops.length} przystanków · {item.boxCount} pudełek
                  </p>
                  <RouteSummary data={item} />
                </li>
              );
            })}
          </ul>
          {allocate.variables?.courierIds
            .filter((id) => !allocate.data.some((item) => item.route.courierId === id))
            .map((id) => {
              const courier = couriers.data?.find((item) => item.id === id);
              return (
                <p key={id}>
                  {courier ? `${courier.firstName} ${courier.lastName}` : id} · Brak przydzielonych
                  dostaw
                </p>
              );
            })}
        </section>
      )}
      {deliveries.data && (
        <div className="order-panel checkout-panel">
          <h2>Dostawy na wybrany dzień</h2>
          <p className="input-hint">
            Nierozpoznane adresy i adresy w trakcie weryfikacji nie są dodawane do trasy.
          </p>
          {!deliveries.data.length && (
            <p>
              Brak dostaw na wybrany dzień. Wybierz inny dzień lub poczekaj na potwierdzenie
              zamówień.
            </p>
          )}
          <ul className="admin-delivery-list">
            {deliveries.data.map((delivery) => (
              <li key={delivery.id}>
                <strong>
                  {delivery.street}, {delivery.city}
                </strong>
                <span>
                  {{
                    SCHEDULED: 'Zaplanowana',
                    ASSIGNED: 'Przypisana do trasy',
                    IN_TRANSIT: 'W trasie',
                    DELIVERED: 'Dostarczona',
                    FAILED: 'Nieudana',
                    CANCELLED: 'Anulowana',
                  }[delivery.status] ?? delivery.status}{' '}
                  ·{' '}
                  {
                    {
                      PENDING: 'Weryfikacja w toku',
                      VERIFIED: 'Lokalizacja potwierdzona',
                      FAILED: 'Adres wymaga weryfikacji',
                    }[delivery.geocodingStatus]
                  }
                </span>
                <small>Zamówienie: {delivery.orderId}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
