import { z } from 'zod';
import {
  deliveryTrackingItemSchema,
  routeAlgorithmSchema,
  routeMapSchema,
  type RouteAlgorithm,
} from '@nutriplan/contracts';
import { api } from './http';
const dateTime = z.iso.datetime();
export const courierRouteSchema = z.object({
  route: z.object({
    id: z.uuid(),
    courierId: z.uuid(),
    date: z.iso.date(),
    algorithm: routeAlgorithmSchema.optional(),
    status: z.enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED']),
    totalDistanceM: z.number().int(),
    totalDurationS: z.number().int(),
    stopCount: z.number().int(),
    departureAt: dateTime,
    estimatedReturnAt: dateTime,
    startedAt: dateTime.nullable(),
    completedAt: dateTime.nullable(),
    matrixSource: z.enum(['ORS', 'HAVERSINE', 'MOCK']),
    delaySeconds: z.number().int(),
  }),
  stops: z.array(
    z.object({
      id: z.uuid(),
      sequence: z.number().int(),
      deliveryId: z.uuid(),
      orderId: z.uuid(),
      deliveryDate: z.iso.date(),
      estimatedAt: dateTime,
      completedAt: dateTime.nullable(),
      legDistanceM: z.number().int(),
      legDurationS: z.number().int(),
      status: z.enum(['SCHEDULED', 'ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'CANCELLED']),
      street: z.string(),
      city: z.string(),
      postalCode: z.string(),
      timeWindowFrom: z.string(),
      timeWindowTo: z.string(),
    }),
  ),
});
export type CourierRoute = z.infer<typeof courierRouteSchema>;
export async function getTodayRoute(signal?: AbortSignal) {
  return courierRouteSchema
    .nullable()
    .parse((await api.get('/routes/today', { signal })).data.data);
}
export async function startCourierRoute(id: string) {
  return courierRouteSchema.parse((await api.post(`/routes/${id}/start`)).data.data);
}
export async function completeCourierStop(input: { routeId: string; stopId: string }) {
  return courierRouteSchema.parse(
    (await api.patch(`/routes/${input.routeId}/stops/${input.stopId}/complete`)).data.data,
  );
}
export async function getCouriers(signal?: AbortSignal) {
  return z.array(z.object({ id: z.uuid(), firstName: z.string(), lastName: z.string() })).parse(
    (
      await api.get('/admin/users', {
        params: { role: 'COURIER', isActive: true, limit: 100 },
        signal,
      })
    ).data.data,
  );
}
export async function getDailyDeliveries(date: string, signal?: AbortSignal) {
  return z
    .array(
      z.object({
        id: z.uuid(),
        orderId: z.uuid(),
        status: z.string(),
        geocodingStatus: z.enum(['PENDING', 'VERIFIED', 'FAILED']),
        street: z.string(),
        city: z.string(),
      }),
    )
    .parse((await api.get('/admin/deliveries', { params: { date }, signal })).data.data);
}
export async function generateCourierRoute(input: {
  date: string;
  courierId: string;
  departureTime: string;
  algorithm?: RouteAlgorithm;
}) {
  return courierRouteSchema.parse((await api.post('/admin/routes/generate', input)).data.data);
}

const deliveryListSchema = z.object({
  data: z.array(deliveryTrackingItemSchema),
  meta: z.object({
    page: z.number().int().positive(),
    limit: z.number().int().positive(),
    hasNextPage: z.boolean(),
  }),
});

export async function getMyDeliveries(page: number, signal?: AbortSignal, orderId?: string) {
  return deliveryListSchema.parse(
    (await api.get('/deliveries', { params: { page, orderId }, signal })).data,
  );
}

export async function rescheduleDelivery({ id, date }: { id: string; date: string }) {
  return deliveryTrackingItemSchema.parse(
    (await api.patch(`/deliveries/${id}/date`, { date })).data.data,
  );
}

export async function getRouteMap(id: string, signal?: AbortSignal) {
  return routeMapSchema.parse((await api.get(`/routes/${id}/map`, { signal })).data.data);
}

export async function compareRouteMap(date: string) {
  return routeMapSchema.parse(
    (await api.get('/admin/routes/compare', { params: { date } })).data.data,
  );
}
