import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { AppError, authenticate, NotFoundError, ValidationError } from '@nutriplan/common';
import { z } from 'zod';

const trackingQuery = `
  SELECT d.id,d."orderId",d."scheduledDate"::text AS "deliveryDate",d.status,
         d."deliveryDate"::text AS "originalDate",
         (d."deliveryDate" + 30)::text AS "lastRescheduleDate",
         ((d."scheduledDate" - 2)::timestamp AT TIME ZONE 'UTC') AS "rescheduleUntil",
         (d.status='SCHEDULED' AND $2::timestamptz <=
           ((d."scheduledDate" - 2)::timestamp AT TIME ZONE 'UTC')) AS "canReschedule",
         d."timeWindowFrom",d."timeWindowTo",d."timeWindowZone",d."deliveredAt",
         CASE WHEN d.status IN ('ASSIGNED','IN_TRANSIT') THEN s."estimatedAt" END AS "estimatedAt"
    FROM "Delivery" d LEFT JOIN "RouteStop" s ON s."deliveryId"=d.id
   WHERE d."userId"=$1
`;

export function createDeliveryTrackingApi(db: Pool, jwtSecret: string, now = () => new Date()) {
  const router = Router();
  const route =
    (fn: RequestHandler): RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };
  const ownDeliveries = authenticate({ secret: jwtSecret });
  router.get(
    '/api/v1/deliveries',
    ownDeliveries,
    route(async (req, res) => {
      const pagination = z
        .object({
          scope: z.literal('upcoming').optional(),
          orderId: z.uuid().optional(),
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(50).default(25),
        })
        .strict()
        .safeParse(req.query);
      if (!pagination.success) throw new ValidationError('Nieprawidłowe filtry dostaw');
      const { orderId, page, limit } = pagination.data;
      const ordering = pagination.data.scope === 'upcoming'
        ? ` AND d.status IN ('SCHEDULED','ASSIGNED','IN_TRANSIT')
            AND (d."scheduledDate" >= ($2::timestamptz AT TIME ZONE 'Europe/Warsaw')::date OR d.status='IN_TRANSIT')
            ORDER BY d."scheduledDate",d."timeWindowFrom",d.id`
        : ' ORDER BY d."scheduledDate" DESC,d.id';
      const { rows } = await db.query(
        trackingQuery +
          ' AND ($3::uuid IS NULL OR d."orderId"=$3) ' + ordering + ' LIMIT $4 OFFSET $5',
        [req.user!.id, now(), orderId ?? null, limit + 1, limit * (page - 1)],
      );
      res.set('Cache-Control', 'no-store').json({
        data: rows.slice(0, limit),
        meta: { page, limit, hasNextPage: rows.length > limit },
      });
    }),
  );
  router.get(
    '/api/v1/deliveries/:id',
    ownDeliveries,
    route(async (req, res) => {
      const id = z.uuid().safeParse(req.params.id);
      if (!id.success) throw new ValidationError('Nieprawidłowy identyfikator dostawy');
      const { rows } = await db.query(trackingQuery + ' AND d.id=$3', [
        req.user!.id,
        now(),
        id.data,
      ]);
      if (!rows[0]) throw new NotFoundError('Dostawa nie istnieje');
      res.set('Cache-Control', 'no-store').json({ data: rows[0] });
    }),
  );
  router.patch(
    '/api/v1/deliveries/:id/date',
    ownDeliveries,
    route(async (req, res) => {
      const id = z.uuid().safeParse(req.params.id);
      const body = z.object({ date: z.iso.date() }).strict().safeParse(req.body);
      if (
        !id.success ||
        !body.success ||
        body.data.date < '2000-01-01' ||
        body.data.date > '9999-12-31'
      )
        throw new ValidationError('Wybierz poprawną datę dostawy');
      const { date } = body.data;
      const tx = await db.connect();
      const params = [req.user!.id, now(), id.data];
      try {
        await tx.query('BEGIN');
        const updated = await tx.query(
          `UPDATE "Delivery"
              SET "rescheduledDate"=NULLIF($4::date,"deliveryDate"), "reminderQueuedAt"=NULL
            WHERE id=$3 AND "userId"=$1 AND status='SCHEDULED'
              AND "scheduledDate"<>$4::date
              AND $2::timestamptz <= (("scheduledDate" - 2)::timestamp AT TIME ZONE 'UTC')
              AND $2::timestamptz <= (($4::date - 2)::timestamp AT TIME ZONE 'UTC')
              AND $4::date BETWEEN "deliveryDate" AND "deliveryDate" + 30`,
          [...params, date],
        );
        const { rows } = await tx.query(trackingQuery + ' AND d.id=$3', params);
        if (!rows[0]) throw new NotFoundError('Dostawa nie istnieje');
        if (!updated.rowCount && rows[0].deliveryDate !== date)
          throw new AppError('Wybrany termin jest niedostępny lub minął czas na zmianę dostawy', {
            statusCode: 409,
            code: 'DELIVERY_DATE_UNAVAILABLE',
          });
        await tx.query('COMMIT');
        res.set('Cache-Control', 'no-store').json({ data: rows[0] });
      } catch (error) {
        await tx.query('ROLLBACK');
        if (
          typeof error === 'object' &&
          error !== null &&
          'constraint' in error &&
          error.constraint === 'Delivery_order_scheduled_date_key'
        )
          throw new AppError('Masz już dostawę z tego zamówienia w wybranym dniu', {
            statusCode: 409,
            code: 'DELIVERY_DATE_OCCUPIED',
          });
        throw error;
      } finally {
        tx.release();
      }
    }),
  );
  return router;
}
