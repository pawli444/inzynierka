import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import { timingSafeEqual } from 'node:crypto';
import type Redis from 'ioredis';
import {
  attachApiDocs,
  attachServiceMetrics,
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
  authenticate,
  createErrorHandler,
  createRedisRateLimiter,
  ForbiddenError,
  notFoundHandler,
  normalizeError,
  outboxMetrics,
  requestIdMiddleware,
  ValidationError,
  logger as defaultLogger,
} from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { PaymentsConfig } from './config.ts';
import type { CheckoutClient } from './stripe.ts';
import { checkout, checkoutBody, type CheckoutLogger } from './checkout.ts';
import { applyStripeEvent, verifyWebhook } from './webhook.ts';
import { paymentByOrder, listPayments } from './repository.ts';
import { PaymentStatus } from './generated/prisma/enums.ts';

const route =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function createPaymentsApp({
  db,
  redis,
  config,
  stripe,
  fetchImpl,
  rateLimiterFactory = createRedisRateLimiter,
  now,
  logger = defaultLogger,
}: {
  db: PrismaClient;
  redis: Redis;
  config: PaymentsConfig;
  stripe: CheckoutClient;
  fetchImpl?: typeof fetch;
  rateLimiterFactory?: typeof createRedisRateLimiter;
  now?: () => Date;
  logger?: CheckoutLogger;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'payments-service');
  attachServiceMetrics(app, {
    service: 'payments-service',
    token: config.serviceToken,
    readOutbox: () => outboxMetrics(db),
  });
  app.post(
    '/api/v1/payments/webhook',
    express.raw({ type: 'application/json', limit: '100kb' }),
    route(async (req, res) => {
      const event = verifyWebhook(req.body, req.get('stripe-signature'), config.webhookSecret);
      try {
        await applyStripeEvent(db, stripe, event, req.correlationId!);
      } catch (error) {
        logger.warn(
          { eventId: event.id, type: event.type, correlationId: req.correlationId },
          'Stripe event reconciliation failed',
        );
        throw error;
      }
      res.json({ received: true });
    }),
  );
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
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get(
    '/health/ready',
    route(async (_req, res) => {
      await Promise.all([db.$queryRaw`SELECT 1`, redis.ping()]);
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
  const orderId = (value: unknown) => {
    const parsed = z.string().uuid().safeParse(value);
    if (!parsed.success) throw new ValidationError('Nieprawidłowy identyfikator zamówienia');
    return parsed.data.toLowerCase();
  };
  app.get(
    '/internal/payments/:orderId',
    requireService,
    route(async (req, res) => {
      const payment = await paymentByOrder(db, orderId(req.params.orderId));
      res.set('Cache-Control', 'no-store');
      res.json({
        data: { ...payment.data, userId: payment.userId, stripeSessionId: payment.stripeSessionId },
      });
    }),
  );
  app.get(
    '/api/v1/payments',
    authenticate({ secret: config.jwtSecret }),
    route(async (req, res) => {
      const query = z
        .object({
          page: z.coerce.number().int().min(1).max(10000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          status: z.enum(PaymentStatus).optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!query.success) throw new ValidationError('Nieprawidłowa paginacja lub status płatności');
      res.set('Cache-Control', 'no-store');
      res.json(await listPayments(db, req.user!.id, query.data));
    }),
  );
  app.get(
    '/api/v1/payments/:orderId',
    authenticate({ secret: config.jwtSecret }),
    route(async (req, res) => {
      const payment = await paymentByOrder(db, orderId(req.params.orderId));
      if (payment.userId !== req.user!.id) throw new ForbiddenError();
      res.set('Cache-Control', 'no-store');
      res.json({ data: payment.data });
    }),
  );
  app.post(
    '/api/v1/payments/checkout',
    authenticate({ secret: config.jwtSecret }),
    rateLimiterFactory({ redis, windowMs: 3600000, max: 10, keyPrefix: 'payments:checkout' }),
    route(async (req, res) => {
      const body = checkoutBody.safeParse(req.body);
      if (!body.success) throw new ValidationError('Podaj wyłącznie orderId');
      const result = await checkout({
        db,
        config,
        stripe,
        userId: req.user!.id,
        orderId: body.data.orderId,
        correlationId: req.correlationId!,
        fetchImpl,
        now,
        logger,
      });
      res.set('Cache-Control', 'no-store');
      res.set('Idempotency-Replayed', String(result.replayed));
      res.status(result.replayed ? 200 : 201).json({ data: result.data });
    }),
  );
  app.use(notFoundHandler);
  // Error objects from SDKs/DB drivers are deliberately excluded from payment logs.
  const logFailure: ErrorRequestHandler = (error, req, _res, next) => {
    const normalized = normalizeError(error);
    if (normalized.statusCode >= 500)
      logger.error(
        {
          code: normalized.code,
          correlationId: req.correlationId,
          method: req.method,
          path: req.path,
        },
        'Payment request failed',
      );
    next(error);
  };
  app.use(logFailure);
  app.use(createErrorHandler());
  return app;
}
