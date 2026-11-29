import { z } from 'zod';

export const routeAlgorithmSchema = z.enum([
  'NEAREST_NEIGHBOR',
  'NEAREST_NEIGHBOR_MULTI_START',
  'NEAREST_NEIGHBOR_2OPT',
]);
export type RouteAlgorithm = z.infer<typeof routeAlgorithmSchema>;
export const mapPointSchema = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export const routeMapSchema = z.object({
  depot: mapPointSchema,
  stops: z.array(
    z.object({
      sequence: z.number().int().positive(),
      point: mapPointSchema,
      address: z.string(),
      estimatedAt: z.iso.datetime().nullable(),
      status: z.string(),
    }),
  ),
  paths: z
    .array(
      z.object({
        algorithm: routeAlgorithmSchema,
        source: z.enum(['ORS', 'DIRECT', 'MOCK']),
        coordinates: z.array(mapPointSchema).min(2),
        distanceM: z.number().nonnegative(),
        drivingTimeS: z.number().nonnegative(),
      }),
    )
    .min(1)
    .max(2),
});
export type RouteMapData = z.infer<typeof routeMapSchema>;

export const deliveryTrackingItemSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  deliveryDate: z.iso.date(),
  originalDate: z.iso.date().optional(),
  lastRescheduleDate: z.iso.date().optional(),
  rescheduleUntil: z.iso.datetime().optional(),
  canReschedule: z.boolean().optional(),
  status: z.enum(['SCHEDULED', 'ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'CANCELLED']),
  timeWindowZone: z.enum(['UTC', 'Europe/Warsaw']).optional(),
      timeWindowFrom: z.string(),
  timeWindowTo: z.string(),
  estimatedAt: z.iso.datetime().nullable(),
  deliveredAt: z.iso.datetime().nullable(),
});
