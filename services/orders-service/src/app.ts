import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import {
  authenticate,
  createErrorHandler,
  notFoundHandler,
  requestIdMiddleware,
  ValidationError,
  requireRole,
  requireOwnership,
  NotFoundError,
  ForbiddenError,
  outboxMetrics,
} from '@nutriplan/common';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { orderStatusSchema } from '@nutriplan/contracts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { checkoutBody, createOrder, idempotencyHeader } from './checkout.ts';
import { adminNextStates, transition } from './states.ts';

const route =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function createOrdersApp({
  db,
  config,
  fetchImpl,
}: {
  db: PrismaClient;
  config: OrdersConfig;
  fetchImpl?: typeof fetch;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.allowedOrigins, credentials: true }));
  app.use(requestIdMiddleware);
  // Record before parsing/I/O, so retries never extend the first request's lead time.
  const started = new WeakMap<express.Request, Date>();
  app.use((req, _res, next) => {
    started.set(req, new Date());
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get(
    '/health/ready',
    route(async (_req, res) => {
      await db.$queryRaw`SELECT 1`;
      res.json({ status: 'ready' });
    }),
  );
  app.get(
    '/internal/outbox/metrics',
    route(async (req, res) => {
      const token = req.get('X-Service-Token') ?? '';
      if (
        Buffer.byteLength(token) !== Buffer.byteLength(config.serviceToken) ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(config.serviceToken))
      )
        throw new ForbiddenError();
      res.json({ data: await outboxMetrics(db) });
    }),
  );
  app.use('/api/v1/orders', authenticate({ secret: config.jwtSecret }));
  app.post(
    '/api/v1/orders',
    route(async (req, res) => {
      const body = checkoutBody.safeParse(req.body);
      const key = idempotencyHeader.safeParse(req.get('Idempotency-Key'));
      if (!body.success || !key.success)
        throw new ValidationError(
          'Oczekiwano mealPlanId i nagłówka Idempotency-Key (1–128 znaków)',
        );
      const result = await createOrder({
        db,
        config,
        body: body.data,
        key: key.data,
        userId: req.user!.id,
        correlationId: req.correlationId!,
        checkoutStartedAt: started.get(req),
        fetchImpl,
      });
      res.set('Idempotency-Replayed', String(result.replayed));
      res.status(result.replayed ? 200 : 201).json({ data: result.order });
    }),
  );
  app.get(
    '/api/v1/orders/:id/history',
    route(async (req, _res, next) => {
      if (!z.string().uuid().safeParse(req.params.id).success)
        throw new ValidationError('Nieprawidłowy identyfikator zamówienia');
      next();
    }),
    requireOwnership(async (req) => {
      const order = await db.order.findUnique({
        where: { id: req.params.id },
        select: { userId: true },
      });
      if (!order) throw new NotFoundError('Zamówienie nie istnieje');
      return order.userId;
    }),
    route(async (req, res) => {
      const order = await db.order.findUnique({
        where: { id: req.params.id },
        include: { history: { orderBy: { sequence: 'asc' } } },
      });
      if (!order) throw new NotFoundError('Zamówienie nie istnieje');
      res.json({
        data: order.history,
        meta: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          allowedNextStatuses: req.user!.role === 'ADMIN' ? adminNextStates(order.status) : [],
        },
      });
    }),
  );
  app.patch(
    '/api/v1/admin/orders/:id/status',
    authenticate({ secret: config.jwtSecret }),
    requireRole('ADMIN'),
    route(async (req, res) => {
      const id = z.string().uuid().safeParse(req.params.id);
      const body = z
        .object({
          status: orderStatusSchema,
          expectedStatus: orderStatusSchema,
          reason: z.string().trim().min(1).max(500),
        })
        .strict()
        .safeParse(req.body);
      if (!id.success || !body.success)
        throw new ValidationError(
          'Podaj identyfikator, status, oczekiwany poprzedni status i powód zmiany',
        );
      const order = await transition(
        db,
        id.data,
        body.data.status,
        body.data.reason,
        { kind: 'admin', actorId: req.user!.id, expectedStatus: body.data.expectedStatus },
        req.correlationId!,
      );
      res.json({ data: { id: order.id, orderNumber: order.orderNumber, status: order.status } });
    }),
  );
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
