import { RouteSummary, routeTime } from '../components/RouteSummary';
import { ListSkeleton } from '../components/ListSkeleton';
import { lazy, Suspense, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import {
  getTodayRoute,
  getRouteMap,
  startCourierRoute,
  completeCourierStop,
  type CourierRoute,
} from '../api/routes';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
const RouteMap = lazy(() => import('../components/RouteMap'));
export function courierError(error: unknown) {
  if (axios.isAxiosError(error) && error.response?.status === 409)
    return 'Stan trasy lub zamówienia nie pozwala na tę operację. Odśwież trasę; zamówienia muszą być ustawione jako „W dostawie”, a przystanki kończone po kolei.';
  return apiError(
    error,
    'Nie udało się zapisać operacji. Odśwież trasę i sprawdź stan przed ponowieniem.',
  );
}
export function CourierRoutePage() {
  usePageTitle('Moja trasa');
  const { user } = useAuth(),
    client = useQueryClient();
  const [showMap, setShowMap] = useState(false);
  const queryKey = ['courier-route', user?.id];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getTodayRoute(signal),
    retry: false,
    refetchInterval: 15000,
  });
  const routeId = query.data?.route.id;
  const mapData = useQuery({
    queryKey: ['courier-map', user?.id, routeId],
    queryFn: ({ signal }) => getRouteMap(routeId!, signal),
    enabled: Boolean(routeId && showMap),
    staleTime: 60_000,
    retry: false,
  });
  const saved = async (data: CourierRoute) => {
    client.setQueryData(queryKey, data);
    await client.invalidateQueries({ queryKey });
    if (showMap)
      await client.invalidateQueries({ queryKey: ['courier-map', user?.id, data.route.id] });
  };
  const start = useMutation({
    mutationFn: startCourierRoute,
    onSuccess: saved,
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const complete = useMutation({
    mutationFn: completeCourierStop,
    onSuccess: saved,
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const data = query.data,
    busy = start.isPending || complete.isPending;
  const next = data?.stops.find((stop) => !stop.completedAt && stop.status !== 'CANCELLED');
  return (
    <section className="admin-page">
      <span className="eyebrow">Dostawy na dziś</span>
      <h1>Moja trasa</h1>
      <p className="input-hint">
        Daty trasy i godziny w tym widoku są podane w UTC. ETA jest szacunkiem i aktualizuje się po
        opóźnieniu.
      </p>
      <button
        className="button secondary"
        disabled={query.isFetching || busy}
        onClick={() => void query.refetch()}
      >
        Odśwież trasę
      </button>
      {query.isPending && <ListSkeleton label="Wczytuję dzisiejsze przystanki…" />}
      {query.isError && (
        <p className="error-message" role="alert">
          {apiError(query.error)}
        </p>
      )}
      {query.isSuccess && !data && (
        <p className="order-panel">
          Nie masz jeszcze przypisanej trasy na dziś. Skontaktuj się z osobą planującą dostawy.
        </p>
      )}
      {data && !query.isError && (
        <>
          <div className="order-panel checkout-panel">
            <h2>
              {data.route.status === 'PLANNED'
                ? 'Trasa gotowa do rozpoczęcia'
                : data.route.status === 'IN_PROGRESS'
                  ? 'Trasa w realizacji'
                  : 'Wszystkie dostawy zakończone'}
            </h2>
            <RouteSummary data={data} />
            <p>
              Zrealizowano {data.stops.filter((stop) => !!stop.completedAt).length} z{' '}
              {data.stops.filter((stop) => stop.status !== 'CANCELLED').length} dostaw.
            </p>
            {data.route.status === 'PLANNED' && (
              <button
                className="button primary"
                disabled={busy || query.isFetching}
                onClick={() => start.mutate(data.route.id)}
              >
                {start.isPending ? 'Rozpoczynam…' : 'Rozpocznij trasę'}
              </button>
            )}
          </div>
          <div className="order-panel">
            <button
              className="button secondary"
              type="button"
              aria-expanded={showMap}
              onClick={() => setShowMap(!showMap)}
            >
              {showMap ? 'Ukryj mapę' : 'Pokaż mapę trasy'}
            </button>
            {showMap && (
              <>
                {mapData.isPending && <p role="status">Wczytuję mapę…</p>}
                {mapData.isError && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => void mapData.refetch()}
                  >
                    Mapa niedostępna. Ponów wczytywanie
                  </button>
                )}
                {mapData.data && (
                  <Suspense fallback={<p role="status">Wczytuję mapę…</p>}>
                    <RouteMap data={mapData.data} />
                  </Suspense>
                )}
              </>
            )}
          </div>
          <ol className="courier-stops">
            {data.stops.map((stop) => (
              <li className="order-panel" key={stop.id}>
                <span className="eyebrow">Przystanek {stop.sequence}</span>
                <h2>{stop.street}</h2>
                <p>
                  {stop.postalCode} {stop.city}
                </p>
                <p>
                  Przewidywany przyjazd: <strong>{routeTime(stop.estimatedAt)} UTC</strong> · okno{' '}
                  {stop.timeWindowFrom}–{stop.timeWindowTo}
                </p>
                {stop.completedAt ? (
                  <p className="success-message">
                    Dostawa potwierdzona o {routeTime(stop.completedAt)} UTC.
                  </p>
                ) : stop.status === 'CANCELLED' ? (
                  <p>Ta dostawa została anulowana.</p>
                ) : data.route.status === 'IN_PROGRESS' && next?.id === stop.id ? (
                  <button
                    className="button primary"
                    disabled={busy || query.isFetching}
                    onClick={() => complete.mutate({ routeId: data.route.id, stopId: stop.id })}
                  >
                    {complete.isPending ? 'Zapisuję dostawę…' : 'Potwierdź dostarczenie'}
                  </button>
                ) : (
                  <p className="input-hint">
                    {data.route.status === 'PLANNED'
                      ? 'Najpierw rozpocznij trasę.'
                      : 'Zakończ poprzedni przystanek.'}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {(start.isError || complete.isError) && (
        <p className="error-message" role="alert">
          {courierError(start.error ?? complete.error)}
        </p>
      )}
    </section>
  );
}
