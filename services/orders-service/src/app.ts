import express, { type RequestHandler } from 'express';
import {
  attachApiDocs,
  attachServiceMetrics,
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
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
import { listOrders, orderSnapshot, publicOrderDetails } from './repository.ts';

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
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'orders-service');
  attachServiceMetrics(app, {
    service: 'orders-service',
    token: config.serviceToken,
    readOutbox: () => outboxMetrics(db),
  });
  // Record before parsing/I/O, so retries never extend the first request's lead time.
  const started = new WeakMap<express.Request, Date>();
  app.use((req, _res, next) => {
    started.set(req, new Date());
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(validateRequestData);
  const requireService: RequestHandler = (req, _res, next) => {
    const token = req.get('X-Service-Token') ?? '';
    if (
      Buffer.byteLength(token) !== Buffer.byteLength(config.serviceToken) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(config.serviceToken))
    )
      return next(new ForbiddenError());
    next();
  };
  const validOrderId = route(async (req, _res, next) => {
    const parsed = z.string().uuid().safeParse(req.params.id);
    if (!parsed.success) throw new ValidationError('Nieprawidłowy identyfikator zamówienia');
    req.params.id = parsed.data.toLowerCase();
    next();
  });
  const ownsOrder = requireOwnership(async (req) => {
    const order = await db.order.findUnique({
      where: { id: req.params.id },
      select: { userId: true },
    });
    if (!order) throw new NotFoundError('Zamówienie nie istnieje');
    return order.userId;
  });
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
    requireService,
    route(async (_req, res) => {
      res.json({ data: await outboxMetrics(db) });
    }),
  );
  app.get(
    '/internal/orders/:id',
    requireService,
    validOrderId,
    route(async (req, res) => {
      res.json({ data: await orderSnapshot(db, req.params.id) });
    }),
  );
  app.use('/api/v1/orders', authenticate({ secret: config.jwtSecret }));
  app.get(
    '/api/v1/orders',
    requireOwnership((req) => req.user?.id),
    route(async (req, res) => {
      const parsed = z
        .object({
          page: z.coerce.number().int().min(1).max(10000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          status: orderStatusSchema.optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success)
        throw new ValidationError('Nieprawidłowa paginacja lub status zamówienia');
      res.json(await listOrders(db, req.user!.id, parsed.data));
    }),
  );
  app.get(
    '/api/v1/orders/:id',
    validOrderId,
    ownsOrder,
    route(async (req, res) => {
      res.json({ data: publicOrderDetails(await orderSnapshot(db, req.params.id)) });
    }),
  );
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
    validOrderId,
    ownsOrder,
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
