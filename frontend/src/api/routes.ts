import { z } from 'zod';
import {
  deliveryTrackingItemSchema,
  routeAlgorithmSchema,
  routeMapSchema,
  orderMealSlots,
  type RouteAlgorithm,
} from '@nutriplan/contracts';
import { api } from './http';
import { getAdminUsers } from './admin-users';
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
      timeWindowZone: z.enum(['UTC', 'Europe/Warsaw']).optional(),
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
  const filters = { role: 'COURIER', isActive: 'true', limit: 100 };
  const first = await getAdminUsers({ ...filters, page: 1 }, signal);
  const couriers = [...first.data];
  for (let page = 2; page <= first.meta.totalPages; page++) {
    couriers.push(...(await getAdminUsers({ ...filters, page }, signal)).data);
  }
  return Array.from(
    new Map(
      couriers.map(({ id, firstName, lastName }) => [id, { id, firstName, lastName }]),
    ).values(),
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

const shiftTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);
export const courierProfile = z
  .object({
    capacityBoxes: z.int().min(orderMealSlots.length).max(2_147_483_647),
    workFrom: shiftTime,
    workTo: shiftTime,
    area: z
      .tuple([longitude, latitude, longitude, latitude])
      .refine(([west, south, east, north]) => west < east && south < north)
      .nullable(),
  })
  .refine(({ workFrom, workTo }) => workFrom < workTo);
export type CourierProfile = z.infer<typeof courierProfile>;

export async function getCourierProfile(id: string, signal?: AbortSignal) {
  return courierProfile
    .nullable()
    .parse((await api.get(`/admin/routes/couriers/${id}`, { signal })).data.data);
}

export async function saveCourierProfile({ id, profile }: { id: string; profile: CourierProfile }) {
  return courierProfile.parse((await api.put(`/admin/routes/couriers/${id}`, profile)).data.data);
}

export async function allocateCourierRoutes(input: {
  date: string;
  courierIds: string[];
  algorithm: RouteAlgorithm;
}) {
  return z
    .array(courierRouteSchema.extend({ boxCount: z.int().positive() }))
    .parse((await api.post('/admin/routes/allocate', input)).data.data);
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
