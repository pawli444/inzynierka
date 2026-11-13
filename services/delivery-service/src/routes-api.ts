import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import {
  authenticate,
  requireRole,
  ValidationError,
  ConflictError,
  ServiceUnavailableError,
} from '@nutriplan/common';
import { OrsClient, pointSchema, type Point } from './ors-client.ts';
import { planNearestNeighborRoute } from './route-planning.ts';
import { routeView, startRoute, completeStop } from './courier.ts';
export interface DeliveryApiDependencies {
  ors: OrsClient;
  serviceToken: string;
  usersUrl: string;
  ordersUrl: string;
  depot: Point;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}
export function createRoutesApi(db: Pool, jwtSecret: string, deps?: DeliveryApiDependencies) {
  const router = Router(),
    route =
      (fn: RequestHandler): RequestHandler =>
      (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next);
      };
  const now = () => deps?.now?.() ?? new Date();
  async function internal(base: string, path: string) {
    if (!deps) throw new ServiceUnavailableError('Planowanie tras nie jest skonfigurowane');
    try {
      const response = await (deps.fetchImpl ?? fetch)(new URL(path, base), {
        headers: { 'X-Service-Token': deps.serviceToken },
        signal: AbortSignal.timeout(4000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Unavailable');
      return (await response.json()).data;
    } catch {
      throw new ServiceUnavailableError('Nie można potwierdzić kuriera lub zamówienia');
    }
  }
  async function checkOrders(ids: string[]) {
    if (!deps) throw new ServiceUnavailableError();
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const data = z
          .object({ id: z.uuid(), status: z.string() })
          .safeParse(await internal(deps.ordersUrl, `/internal/orders/${id}`));
        if (!data.success || data.data.id !== id) throw new ServiceUnavailableError();
        if (!['OUT_FOR_DELIVERY', 'DELIVERED'].includes(data.data.status))
          throw new ConflictError(
            'Najpierw ustaw zamówienie w statusie W dostawie w obsłudze zamówień.',
          );
      }),
    );
  }
  router.use('/api/v1/admin', authenticate({ secret: jwtSecret }), requireRole('ADMIN'));
  router.get(
    '/api/v1/admin/deliveries',
    route(async (req, res) => {
      const date = z.object({ date: z.iso.date() }).strict().safeParse(req.query);
      if (!date.success) throw new ValidationError('Podaj dzień YYYY-MM-DD');
      const data = (
        await db.query(
          'SELECT id,"orderId","deliveryDate"::text,status,"geocodingStatus","geocodingFailureCode",address->>\'street\' AS street,address->>\'city\' AS city FROM "Delivery" WHERE "deliveryDate"=$1 ORDER BY "createdAt",id',
          [date.data.date],
        )
      ).rows;
      res.json({ data });
    }),
  );
  router.post(
    '/api/v1/admin/routes/generate',
    route(async (req, res) => {
      if (!deps) throw new ServiceUnavailableError('Planowanie tras nie jest skonfigurowane');
      const input = z
        .object({
          date: z.iso.date(),
          courierId: z.uuid(),
          departureTime: z
            .string()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
            .length(5)
            .default('06:00'),
        })
        .strict()
        .safeParse(req.body);
      if (!input.success || input.data.date < now().toISOString().slice(0, 10))
        throw new ValidationError(
          'Podaj dzisiejszą lub przyszłą datę, kuriera i godzinę HH:MM UTC',
        );
      const contact = z
        .object({ id: z.uuid(), role: z.literal('COURIER'), isActive: z.literal(true) })
        .safeParse(
          await internal(deps.usersUrl, `/internal/users/${input.data.courierId}/contact`),
        );
      if (!contact.success || contact.data.id !== input.data.courierId)
        throw new ValidationError('Wybierz aktywne konto kuriera');
      const ids = (
        await db.query(
          'SELECT id FROM "Delivery" WHERE "deliveryDate"=$1 AND status=\'SCHEDULED\' AND "geocodingStatus"=\'VERIFIED\' ORDER BY id',
          [input.data.date],
        )
      ).rows.map((row) => row.id as string);
      if (!ids.length)
        throw new ValidationError(
          'Brak zaplanowanych dostaw ze zweryfikowanym adresem na ten dzień',
        );
      pointSchema.parse(deps.depot);
      const result = await planNearestNeighborRoute(
        db,
        deps.ors,
        {
          courierId: input.data.courierId,
          date: input.data.date,
          departureAt: `${input.data.date}T${input.data.departureTime}:00Z`,
          depot: deps.depot,
          deliveryIds: ids,
        },
        { correlationId: req.correlationId, now: now() },
      );
      res
        .status(201)
        .json({ data: await routeView(db, result.route.id, input.data.courierId, true) });
    }),
  );
  router.use(
    '/api/v1/routes',
    authenticate({ secret: jwtSecret }),
    requireRole('ADMIN', 'COURIER'),
  );
  router.get(
    '/api/v1/routes/today',
    requireRole('COURIER'),
    route(async (req, res) => {
      const row = (
        await db.query('SELECT id FROM "Route" WHERE "courierId"=$1 AND date=$2', [
          req.user!.id,
          now().toISOString().slice(0, 10),
        ])
      ).rows[0];
      res.json({ data: row ? await routeView(db, row.id, req.user!.id) : null });
    }),
  );
  const validIds: RequestHandler = (req, _res, next) => {
    if (
      !z.uuid().safeParse(req.params.id).success ||
      (req.params.stopId && !z.uuid().safeParse(req.params.stopId).success)
    )
      return next(new ValidationError('Nieprawidłowy identyfikator trasy lub przystanku'));
    req.params.id = req.params.id.toLowerCase();
    if (req.params.stopId) req.params.stopId = req.params.stopId.toLowerCase();
    next();
  };
  const emptyAction: RequestHandler = (req, _res, next) => {
    next(
      z
        .object({})
        .strict()
        .safeParse(req.body ?? {}).success
        ? undefined
        : new ValidationError('Ta operacja nie przyjmuje dodatkowych pól'),
    );
  };
  router.get(
    '/api/v1/routes/:id',
    validIds,
    route(async (req, res) => {
      res.json({
        data: await routeView(db, req.params.id, req.user!.id, req.user!.role === 'ADMIN'),
      });
    }),
  );
  router.post(
    '/api/v1/routes/:id/start',
    requireRole('COURIER'),
    validIds,
    emptyAction,
    route(async (req, res) => {
      const view = await routeView(db, req.params.id, req.user!.id);
      if (view.route.status === 'PLANNED')
        await checkOrders(
          view.stops.filter((stop) => stop.status === 'ASSIGNED').map((stop) => stop.orderId),
        );
      res.json({ data: await startRoute(db, req.params.id, req.user!.id, now()) });
    }),
  );
  router.patch(
    '/api/v1/routes/:id/stops/:stopId/complete',
    requireRole('COURIER'),
    validIds,
    emptyAction,
    route(async (req, res) => {
      const view = await routeView(db, req.params.id, req.user!.id),
        stop = view.stops.find((stop) => stop.id === req.params.stopId);
      if (stop && !stop.completedAt) await checkOrders([stop.orderId]);
      res.json({
        data: await completeStop(
          db,
          req.params.id,
          req.params.stopId,
          req.user!.id,
          req.correlationId!,
          now(),
        ),
      });
    }),
  );
  return router;
}
