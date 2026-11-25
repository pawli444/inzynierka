import type { CourierRoute } from '../api/routes';

export const routeTime = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(
    new Date(value),
  );
export function RouteSummary({ data }: { data: CourierRoute }) {
  return (
    <>
      <p>
        {data.route.date} · {(data.route.totalDistanceM / 1000).toFixed(1)} km · około{' '}
        {Math.ceil(data.route.totalDurationS / 60)} min z obsługą
      </p>
      <p>
        Wyjazd: {routeTime(data.route.startedAt ?? data.route.departureAt)} UTC · przewidywany
        powrót: {routeTime(data.route.estimatedReturnAt)} UTC
      </p>
      {data.route.matrixSource === 'MOCK' && (
        <p className="error-message" role="status">
          Tryb testowy: odległości są syntetyczne.
        </p>
      )}
      {data.route.matrixSource === 'HAVERSINE' && (
        <p className="error-message" role="status">
          Przejazdy oszacowano w linii prostej. Zweryfikuj drogę; te wartości nie są rzeczywistą
          nawigacją.
        </p>
      )}
    </>
  );
}
