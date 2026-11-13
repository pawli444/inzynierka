import type { CourierRoute } from '../api/routes';
export const routeId = 'b9c8b471-869b-4b8f-9a63-6ac9a27c5327';
export const courierId = 'a9c8b471-869b-4b8f-9a63-6ac9a27c5327';
export function courierFixture(status: CourierRoute['route']['status'] = 'PLANNED'): CourierRoute {
  return {
    route: {
      id: routeId,
      courierId,
      date: '2030-01-15',
      status,
      totalDistanceM: 4200,
      totalDurationS: 1600,
      stopCount: 2,
      departureAt: '2030-01-15T06:00:00.000Z',
      estimatedReturnAt: '2030-01-15T06:26:40.000Z',
      startedAt: status === 'PLANNED' ? null : '2030-01-15T06:00:00.000Z',
      completedAt: null,
      matrixSource: 'MOCK',
      delaySeconds: 0,
    },
    stops: [1, 2].map((sequence) => ({
      id: `c9c8b471-869b-4b8f-9a63-6ac9a27c532${sequence}`,
      deliveryId: `d9c8b471-869b-4b8f-9a63-6ac9a27c532${sequence}`,
      orderId: `e9c8b471-869b-4b8f-9a63-6ac9a27c532${sequence}`,
      sequence,
      deliveryDate: '2030-01-15',
      estimatedAt: '2030-01-15T06:10:00.000Z',
      completedAt: null,
      legDistanceM: 1000,
      legDurationS: 600,
      status: status === 'PLANNED' ? 'ASSIGNED' : 'IN_TRANSIT',
      street: `Testowa ${sequence}`,
      city: 'Warszawa',
      postalCode: '00-001',
      timeWindowFrom: '06:00',
      timeWindowTo: '10:00',
    })),
  };
}
