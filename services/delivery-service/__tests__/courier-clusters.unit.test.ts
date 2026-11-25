import { clusterCourierDeliveries } from '../src/courier-clusters.ts';
import type { Point } from '../src/ors-client.ts';

it('clusters nearby deliveries with overlapping areas and respects the matrix and box limits', () => {
  const stops = [21, 21.08, 21.16].flatMap((longitude, group) =>
    [0, 1, 2, 3].map((offset) => ({
      id: `${group}-${offset}`,
      point: [longitude + offset / 1000, 52] as Point,
    })),
  );
  const couriers = ['a', 'b', 'c'].map((id) => ({
    id,
    capacityBoxes: id === 'c' ? 20 : 30,
    area: null,
  }));
  const result = clusterCourierDeliveries(stops, couriers, 4);
  expect(result).toHaveLength(3);
  expect(result.map(({ boxCount }) => boxCount)).toEqual([20, 20, 20]);
  expect(result.map(({ deliveryIds }) => deliveryIds).sort()).toEqual(
    [0, 1, 2].map((group) => stops.slice(group * 4, group * 4 + 4).map(({ id }) => id)),
  );
  expect(clusterCourierDeliveries([...stops].reverse(), [...couriers].reverse(), 4)).toEqual(
    result,
  );
});
