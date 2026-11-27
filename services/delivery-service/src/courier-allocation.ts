import type { Pool } from 'pg';
import { z } from 'zod';
import { ValidationError } from '@nutriplan/common';
import type { RouteAlgorithm } from '@nutriplan/contracts';
import { boxesPerDelivery, clusterCourierDeliveries } from './courier-clusters.ts';
import { pointSchema, type OrsClient, type Point } from './ors-client.ts';
import { planNearestNeighborRoutes } from './route-planning.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);
export const courierProfileSchema = z
  .object({
    capacityBoxes: z.int().min(boxesPerDelivery).max(2_147_483_647),
    workFrom: time,
    workTo: time,
    area: z
      .tuple([longitude, latitude, longitude, latitude])
      .refine(([west, south, east, north]) => west < east && south < north)
      .nullable(),
  })
  .strict()
  .refine(({ workFrom, workTo }) => workFrom < workTo);

type CourierProfile = z.infer<typeof courierProfileSchema>;
type StoredCourier = CourierProfile & { id: string; revision: number };

export async function getCourierProfile(db: Pool, id: string) {
  const { rows } = await db.query<CourierProfile & { id: string }>(
    'SELECT "userId" AS id,"capacityBoxes","workFrom","workTo",area FROM "Courier" WHERE "userId"=$1',
    [id],
  );
  return rows[0] ?? null;
}

export async function saveCourierProfile(db: Pool, id: string, profile: CourierProfile) {
  await db.query(
    `INSERT INTO "Courier" ("userId","capacityBoxes","workFrom","workTo",area)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT ("userId") DO UPDATE SET "capacityBoxes"=EXCLUDED."capacityBoxes",
         "workFrom"=EXCLUDED."workFrom", "workTo"=EXCLUDED."workTo", area=EXCLUDED.area,
         revision="Courier".revision+1`,
    [id, profile.capacityBoxes, profile.workFrom, profile.workTo, profile.area],
  );
}

export async function allocateCourierRoutes(
  db: Pool,
  ors: OrsClient,
  depot: Point,
  {
    date,
    courierIds,
    algorithm,
  }: { date: string; courierIds: string[]; algorithm: RouteAlgorithm },
  options: { now: Date; correlationId: string | undefined },
) {
  const { rows: couriers } = await db.query<StoredCourier>(
    'SELECT "userId" AS id,"capacityBoxes","workFrom","workTo",area,revision FROM "Courier" WHERE "userId"=ANY($1::uuid[])',
    [courierIds],
  );
  if (couriers.length !== courierIds.length)
    throw new ValidationError('Uzupełnij ustawienia wszystkich wybranych kurierów.');
  const { rows } = await db.query<{ id: string; longitude: string; latitude: string }>(
    `SELECT id,longitude,latitude FROM "Delivery"
       WHERE "scheduledDate"=$1 AND status='SCHEDULED' AND "geocodingStatus"='VERIFIED' ORDER BY id`,
    [date],
  );
  if (!rows.length)
    throw new ValidationError('Brak zaplanowanych dostaw ze zweryfikowanym adresem na ten dzień.');
  const stops = rows.map(({ id, longitude, latitude }) => ({
    id,
    point: pointSchema.parse([Number(longitude), Number(latitude)]),
  }));
  const points = new Map(stops.map(({ id, point }) => [id, point]));
  const roster = new Map(couriers.map((courier) => [courier.id, courier]));
  const groups = clusterCourierDeliveries(
    stops,
    couriers,
    Math.floor(Math.sqrt(ors.config.maxPairs)) - 1,
  );
  return planNearestNeighborRoutes(
    db,
    ors,
    groups.map(({ courierId, deliveryIds }) => {
      const courier = roster.get(courierId)!;
      return {
        input: {
          date,
          courierId,
          deliveryIds,
          depot,
          algorithm,
          departureAt: `${date}T${courier.workFrom}:00Z`,
        },
        stopPoints: deliveryIds.map((id) => points.get(id)!),
        shiftEndsAt: new Date(`${date}T${courier.workTo}:00Z`),
        courierRevision: courier.revision,
      };
    }),
    options,
  );
}
