import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { authenticate, NotFoundError, ValidationError } from '@nutriplan/common';
import { z } from 'zod';

const trackingQuery = `
  SELECT d.id,d."orderId",d."deliveryDate"::text AS "deliveryDate",d.status,
         d."timeWindowFrom",d."timeWindowTo",d."deliveredAt",
         CASE WHEN d.status IN ('ASSIGNED','IN_TRANSIT') THEN s."estimatedAt" END AS "estimatedAt"
    FROM "Delivery" d LEFT JOIN "RouteStop" s ON s."deliveryId"=d.id
   WHERE d."userId"=$1
`;

export function createDeliveryTrackingApi(db: Pool, jwtSecret: string) {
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
          orderId: z.uuid().optional(),
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(50).default(25),
        })
        .strict()
        .safeParse(req.query);
      if (!pagination.success) throw new ValidationError('Nieprawidłowe filtry dostaw');
      const { orderId, page, limit } = pagination.data;
      const { rows } = await db.query(
        trackingQuery +
          ' AND ($2::uuid IS NULL OR d."orderId"=$2) ORDER BY d."deliveryDate" DESC,d.id LIMIT $3 OFFSET $4',
        [req.user!.id, orderId ?? null, limit + 1, limit * (page - 1)],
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
      const { rows } = await db.query(trackingQuery + ' AND d.id=$2', [req.user!.id, id.data]);
      if (!rows[0]) throw new NotFoundError('Dostawa nie istnieje');
      res.set('Cache-Control', 'no-store').json({ data: rows[0] });
    }),
  );
  return router;
}
