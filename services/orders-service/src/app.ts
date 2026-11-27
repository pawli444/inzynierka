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
  ConflictError,
  paginationMeta,
  allowBodyFields,
} from '@nutriplan/common';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { orderStatusSchema } from '@nutriplan/contracts';
import { Prisma, type PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { checkoutBody, createOrder, idempotencyHeader, quoteOrderDiscount } from './checkout.ts';
import {
  createDiscountBody,
  discountQuoteBody,
  discountRules,
  listDiscountCodes,
} from './discounts.ts';
import { adminNextStates, transition } from './states.ts';
import { cancellationBody, requestCancellation } from './cancellations.ts';
import { changeSubscriptionStatus, listSubscriptions } from './subscriptions.ts';
import {
  adminOrderStats,
  listAdminOrders,
  listOrders,
  orderSnapshot,
  publicOrderDetails,
} from './repository.ts';

const adminFilters = z.object({
  status: orderStatusSchema.optional(),
  userId: z
    .uuid()
    .transform((id) => id.toLowerCase())
    .optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const DAY_MS = 86_400_000;
function orderPeriod(from?: string, to?: string) {
  const start = from ? new Date(from) : undefined;
  const end = to ? new Date(new Date(to).getTime() + DAY_MS) : undefined;
  if (start && end && start >= end)
    throw new ValidationError('Data od musi poprzedzać datę do lub być jej równa');
  return { from: start, until: end };
}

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
      const order = await orderSnapshot(db, req.params.id);
      const renewalSubscription = order.renewalSubscriptionId
        ? await db.subscription.findUnique({
            where: { id: order.renewalSubscriptionId },
            select: {
              id: true,
              userId: true,
              paymentMandateId: true,
              status: true,
              maxTotalPln: true,
            },
          })
        : undefined;
      res.json({ data: { ...order, ...(renewalSubscription ? { renewalSubscription } : {}) } });
    }),
  );
  app.get(
    '/internal/subscriptions/:id',
    requireService,
    route(async (req, res) => {
      const id = z.uuid().safeParse(req.params.id);
      if (!id.success) throw new ValidationError('Nieprawidłowy identyfikator subskrypcji');
      const subscription = await db.subscription.findUnique({
        where: { id: id.data.toLowerCase() },
        select: { id: true, userId: true, status: true, nextRenewalAt: true, nextWeekStart: true },
      });
      if (!subscription) throw new NotFoundError('Nie znaleziono subskrypcji');
      res.set('Cache-Control', 'no-store').json({ data: subscription });
    }),
  );
  app.use(
    '/api/v1/subscriptions',
    authenticate({ secret: config.jwtSecret }),
    requireRole('CLIENT'),
  );
  app.get(
    '/api/v1/subscriptions',
    route(async (req, res) => {
      const query = z
        .object({
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        })
        .strict()
        .safeParse(req.query);
      if (!query.success) throw new ValidationError('Nieprawidłowa paginacja subskrypcji');
      res
        .set('Cache-Control', 'no-store')
        .json(await listSubscriptions(db, req.user!.id, query.data.page, query.data.limit));
    }),
  );
  for (const action of ['pause', 'cancel'] as const) {
    app.post(
      `/api/v1/subscriptions/:id/${action}`,
      allowBodyFields(),
      route(async (req, res) => {
        const parsed = z.uuid().safeParse(req.params.id);
        if (!parsed.success) throw new ValidationError('Nieprawidłowy identyfikator subskrypcji');
        const data = await changeSubscriptionStatus(
          db,
          parsed.data.toLowerCase(),
          req.user!.id,
          action,
        );
        res.set('Cache-Control', 'no-store').json({ data });
      }),
    );
  }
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
    '/api/v1/orders/validate-discount',
    route(async (req, res) => {
      const input = discountQuoteBody.safeParse(req.body);
      if (!input.success) throw new ValidationError('Podaj zaakceptowany plan i poprawny kod.');
      const quote = await quoteOrderDiscount({
        ...input.data,
        db,
        config,
        userId: req.user!.id,
        correlationId: req.correlationId!,
        fetchImpl,
      });
      res.set('Cache-Control', 'no-store').json({ data: quote });
    }),
  );
  app.post(
    '/api/v1/orders',
    route(async (req, res) => {
      const body = checkoutBody.safeParse(req.body);
      const key = idempotencyHeader.safeParse(req.get('Idempotency-Key'));
      if (!body.success || !key.success)
        throw new ValidationError(
          'Podaj identyfikator planu, klucz Idempotency-Key i kwotę po rabacie, jeśli używasz kodu.',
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
        include: {
          history: { orderBy: { sequence: 'asc' } },
          cancellation: { select: { completedAt: true } },
        },
      });
      if (!order) throw new NotFoundError('Zamówienie nie istnieje');
      res.set('Cache-Control', 'no-store').json({
        data: order.history,
        meta: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          allowedNextStatuses: req.user!.role === 'ADMIN' ? adminNextStates(order.status) : [],
          ...(req.user!.role === 'ADMIN' && {
            cancellationStatus: order.cancellation
              ? order.cancellation.completedAt
                ? 'COMPLETED'
                : 'PENDING'
              : null,
          }),
        },
      });
    }),
  );
  app.use('/api/v1/admin/orders', authenticate({ secret: config.jwtSecret }), requireRole('ADMIN'));
  app.get(
    '/api/v1/admin/orders/discounts',
    route(async (req, res) => {
      const input = z
        .object({
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        })
        .strict()
        .safeParse(req.query);
      if (!input.success) throw new ValidationError('Nieprawidłowa paginacja kodów.');
      const { page, limit } = input.data;
      const [codes, total] = await listDiscountCodes(db, page, limit);
      res.set('Cache-Control', 'no-store').json({
        data: codes.map(({ _count, ...code }) => ({ ...code, uses: _count.orders })),
        meta: paginationMeta({ page, limit, total }),
      });
    }),
  );
  app.post(
    '/api/v1/admin/orders/discounts',
    route(async (req, res) => {
      const input = createDiscountBody.safeParse(req.body);
      if (!input.success) throw new ValidationError('Podaj poprawny kod oraz zasady rabatu.');
      try {
        const data = await db.discountCode.create({ data: input.data });
        res.status(201).set('Cache-Control', 'no-store').json({ data });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          throw new ConflictError('Kod już istnieje.');
        throw error;
      }
    }),
  );
  app.get(
    '/api/v1/admin/orders/discounts/:id',
    validOrderId,
    route(async (req, res) => {
      const code = await db.discountCode.findUnique({
        where: { id: req.params.id },
        include: { _count: { select: { orders: true } } },
      });
      if (!code) throw new NotFoundError('Nie znaleziono kodu.');
      const { _count, ...data } = code;
      res.set('Cache-Control', 'no-store').json({ data: { ...data, uses: _count.orders } });
    }),
  );
  app.put(
    '/api/v1/admin/orders/discounts/:id',
    validOrderId,
    route(async (req, res) => {
      const input = discountRules.safeParse(req.body);
      if (!input.success) throw new ValidationError('Podaj poprawne zasady rabatu.');
      const data = await db.discountCode.updateManyAndReturn({
        where: { id: req.params.id },
        data: input.data,
      });
      if (!data.length) throw new NotFoundError('Nie znaleziono kodu.');
      res.set('Cache-Control', 'no-store').json({ data: data[0] });
    }),
  );
  app.delete(
    '/api/v1/admin/orders/discounts/:id',
    validOrderId,
    allowBodyFields(),
    route(async (req, res) => {
      const data = await db.discountCode.updateMany({
        where: { id: req.params.id },
        data: { enabled: false },
      });
      if (!data.count) throw new NotFoundError('Nie znaleziono kodu.');
      res.sendStatus(204);
    }),
  );
  app.get(
    '/api/v1/admin/orders',
    route(async (req, res) => {
      const parsed = adminFilters
        .extend({
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new ValidationError('Nieprawidłowe filtry zamówień lub paginacja');
      const { from, to, ...filters } = parsed.data;
      res
        .set('Cache-Control', 'no-store')
        .json(await listAdminOrders(db, { ...filters, ...orderPeriod(from, to) }));
    }),
  );
  app.get(
    '/api/v1/admin/orders/stats',
    route(async (req, res) => {
      const parsed = adminFilters.strict().safeParse(req.query);
      if (!parsed.success) throw new ValidationError('Nieprawidłowe filtry statystyk zamówień');
      const { from, to, ...filters } = parsed.data;
      const period = orderPeriod(from, to);
      const until =
        period.until ?? new Date(Date.parse(new Date().toISOString().slice(0, 10)) + DAY_MS);
      const start = period.from ?? new Date(until.getTime() - 30 * DAY_MS);
      if (until <= start || until.getTime() - start.getTime() > 90 * DAY_MS)
        throw new ValidationError('Wybierz zakres statystyk od 1 do 90 dni');
      const data = await adminOrderStats(db, { ...filters, from: start, until });
      res.set('Cache-Control', 'no-store').json({
        data,
        meta: {
          from: start.toISOString().slice(0, 10),
          to: new Date(until.getTime() - DAY_MS).toISOString().slice(0, 10),
        },
      });
    }),
  );
  app.post(
    '/api/v1/admin/orders/:id/cancel',
    validOrderId,
    route(async (req, res) => {
      const body = cancellationBody.safeParse(req.body);
      if (!body.success) throw new ValidationError('Podaj wyłącznie powód anulowania');
      const data = await requestCancellation(
        db,
        req.params.id,
        req.user!.id,
        body.data.reason,
        req.correlationId!,
      );
      res
        .set('Cache-Control', 'no-store')
        .status(data.cancellationStatus === 'PENDING' ? 202 : 200)
        .json({ data });
    }),
  );
  app.patch(
    '/api/v1/admin/orders/:id/status',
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
        id.data.toLowerCase(),
        body.data.status,
        body.data.reason,
        { kind: 'admin', actorId: req.user!.id, expectedStatus: body.data.expectedStatus },
        req.correlationId!,
      );
      res.set('Cache-Control', 'no-store').json({
        data: {
          id: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          allowedNextStatuses: adminNextStates(order.status),
        },
      });
    }),
  );
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
