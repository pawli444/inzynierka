import { useEffect, useRef } from 'react';
import { divIcon, latLngBounds, map, marker, polyline, tileLayer, type LatLngTuple } from 'leaflet';
import type { RouteAlgorithm, RouteMapData } from '@nutriplan/contracts';
import { routeAlgorithmLabels } from '../lib/route-algorithm-labels';
import 'leaflet/dist/leaflet.css';
import './route-map.css';

const colors: Record<RouteAlgorithm, string> = {
  NEAREST_NEIGHBOR: '#174b9b',
  NEAREST_NEIGHBOR_MULTI_START: '#174b9b',
  NEAREST_NEIGHBOR_2OPT: '#b34a13',
};
const statuses: Record<string, string> = {
  SCHEDULED: 'Zaplanowana',
  ASSIGNED: 'Przypisana do trasy',
  IN_TRANSIT: 'W drodze',
  DELIVERED: 'Dostarczona',
  FAILED: 'Nieudana',
  CANCELLED: 'Anulowana',
};
const toLatLng = ([longitude, latitude]: [number, number]): LatLngTuple => [latitude, longitude];

function badge(text: string, depot: boolean) {
  const element = document.createElement('span');
  element.textContent = text;
  return divIcon({
    html: element,
    className: depot ? 'route-map-pin route-map-depot' : 'route-map-pin',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function stopPopup(stop: RouteMapData['stops'][number]) {
  const body = document.createElement('div');
  const heading = document.createElement('strong');
  heading.textContent = `Przystanek ${stop.sequence}`;
  body.append(heading);
  for (const text of [
    stop.address,
    statuses[stop.status] ?? stop.status,
    stop.estimatedAt
      ? `Przyjazd około ${new Intl.DateTimeFormat('pl-PL', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'UTC',
        }).format(new Date(stop.estimatedAt))} UTC`
      : 'ETA pojawi się po zapisaniu trasy',
  ]) {
    const line = document.createElement('div');
    line.textContent = text;
    body.append(line);
  }
  return body;
}

export default function RouteMap({ data }: { data: RouteMapData }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const leaflet = map(container.current!, { scrollWheelZoom: false });
    tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      referrerPolicy: 'origin',
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(leaflet);
    const bounds = latLngBounds([toLatLng(data.depot)]);
    for (const [index, path] of data.paths.entries()) {
      const line = polyline(path.coordinates.map(toLatLng), {
        color: colors[path.algorithm],
        weight: index === 0 ? 5 : 3,
        dashArray: index > 0 || path.source !== 'ORS' ? '8 7' : undefined,
      }).addTo(leaflet);
      bounds.extend(line.getBounds());
    }
    marker(toLatLng(data.depot), {
      icon: badge('B', true),
      title: 'Baza kuriera',
    })
      .addTo(leaflet)
      .bindPopup('Baza kuriera');
    for (const stop of data.stops) {
      const position = toLatLng(stop.point);
      bounds.extend(position);
      marker(position, {
        icon: badge(String(stop.sequence), false),
        title: `Przystanek ${stop.sequence}`,
      })
        .addTo(leaflet)
        .bindPopup(stopPopup(stop));
    }
    leaflet.fitBounds(bounds, { padding: [24, 24], maxZoom: 15 });
    return () => {
      leaflet.remove();
    };
  }, [data]);

  return (
    <div>
      <div className="route-map" role="region" aria-label="Mapa trasy" ref={container} />
      <ul className="route-map-legend" aria-label="Legenda trasy">
        {data.paths.map((path) => (
          <li key={path.algorithm}>
            <span aria-hidden="true" style={{ backgroundColor: colors[path.algorithm] }} />
            {routeAlgorithmLabels[path.algorithm]} · {(path.distanceM / 1000).toFixed(2)} km ·{' '}
            {Math.ceil(path.drivingTimeS / 60)} min jazdy
            {path.source !== 'ORS' && ' · linia między punktami'}
          </li>
        ))}
      </ul>
      {data.paths.some(({ source }) => source !== 'ORS') && (
        <p className="input-hint">
          Linia między punktami pokazuje kolejność wizyt bez przebiegu ulic.
        </p>
      )}
      {data.paths.length > 1 && (
        <p className="input-hint">Numery przystanków odpowiadają kolejności zwykłego NN.</p>
      )}
    </div>
  );
}
