import { ValidationError } from '@nutriplan/common';
import { orderMealSlots } from '@nutriplan/contracts';
import { haversine } from './matrix.ts';
import type { Point } from './ors-client.ts';

type DeliveryArea = [west: number, south: number, east: number, north: number];
type CourierCapacity = { id: string; capacityBoxes: number; area: DeliveryArea | null };
type DeliveryPoint = { id: string; point: Point };

export const boxesPerDelivery = orderMealSlots.length;

function covers(area: DeliveryArea | null, [lon, lat]: Point) {
  return !area || (area[0] <= lon && lon <= area[2] && area[1] <= lat && lat <= area[3]);
}

export function clusterCourierDeliveries(
  deliveries: DeliveryPoint[],
  couriers: CourierCapacity[],
  maxStops: number,
) {
  const stops = [...deliveries].sort((a, b) => a.id.localeCompare(b.id));
  const drivers = [...couriers].sort((a, b) => a.id.localeCompare(b.id));
  const capacities = drivers.map((driver) =>
    Math.min(maxStops, Math.floor(driver.capacityBoxes / boxesPerDelivery)),
  );
  if (!stops.length || capacities.reduce((sum, capacity) => sum + capacity, 0) < stops.length)
    throw new ValidationError('Za mała pojemność wybranych kurierów dla zaplanowanych dostaw.');

  const eligible = stops.map(({ point }) =>
    drivers.flatMap(({ area }, index) =>
      capacities[index] > 0 && covers(area, point) ? [index] : [],
    ),
  );
  const centers: Point[] = [];
  for (let driver = 0; driver < drivers.length; driver++) {
    const candidates = stops.filter((_, index) => eligible[index].includes(driver));
    const distanceToCenters = (point: Point) =>
      Math.min(...centers.map((center) => haversine(point, center)));
    const first = candidates.reduce<DeliveryPoint | undefined>(
      (best, stop) =>
        !best || distanceToCenters(stop.point) > distanceToCenters(best.point) ? stop : best,
      undefined,
    );
    centers.push(first?.point ?? [0, 0]);
  }

  const stopOrder = stops
    .map((_, index) => index)
    .sort((a, b) => eligible[a].length - eligible[b].length);
  let previous = '';
  let groups: number[][] = [];
  for (let iteration = 0; iteration < 12; iteration++) {
    groups = drivers.map(() => []);
    const ranked = eligible.map((choices, stop) =>
      [...choices].sort(
        (a, b) =>
          haversine(stops[stop].point, centers[a]) - haversine(stops[stop].point, centers[b]),
      ),
    );
    // Reassign an already placed stop when it frees capacity for a new one.
    function place(stop: number, seen: Set<number>): boolean {
      const choices = ranked[stop].filter((driver) => !seen.has(driver));
      const free = choices.find((driver) => groups[driver].length < capacities[driver]);
      if (free !== undefined) {
        groups[free].push(stop);
        return true;
      }
      for (const driver of choices) {
        if (seen.has(driver)) continue;
        seen.add(driver);
        const group = groups[driver];
        const moved = group.findIndex((other) => place(other, seen));
        if (moved !== -1) {
          group[moved] = stop;
          return true;
        }
      }
      return false;
    }
    for (const stop of stopOrder) {
      if (!place(stop, new Set()))
        throw new ValidationError(
          'Obszary i pojemność kurierów nie pozwalają przydzielić wszystkich dostaw.',
        );
    }
    groups.forEach((group, driver) => {
      if (group.length) {
        const [lon, lat] = group.reduce<Point>(
          ([x, y], stop) => [x + stops[stop].point[0], y + stops[stop].point[1]],
          [0, 0],
        );
        centers[driver] = [lon / group.length, lat / group.length];
        group.sort((a, b) => a - b);
      }
    });
    const assignment = JSON.stringify(groups);
    if (assignment === previous) break;
    previous = assignment;
  }
  return drivers.flatMap(({ id }, index) => {
    const deliveryIds = groups[index].map((stop) => stops[stop].id);
    return deliveryIds.length
      ? [{ courierId: id, deliveryIds, boxCount: deliveryIds.length * boxesPerDelivery }]
      : [];
  });
}
