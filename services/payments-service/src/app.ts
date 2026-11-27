import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import { timingSafeEqual } from 'node:crypto';
import type Redis from 'ioredis';
import {
  attachApiDocs,
  attachServiceMetrics,
  allowBodyFields,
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
  requireRole,
  requestIdMiddleware,
  ValidationError,
  logger as defaultLogger,
} from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { PaymentsConfig } from './config.ts';
import type { PaymentProvider } from './stripe.ts';
import { checkout, checkoutBody, loadOrder, type CheckoutLogger } from './checkout.ts';
import { applyStripeEvent, verifyWebhook } from './webhook.ts';
import { adminPaymentByOrder, paymentByOrder, listPayments } from './repository.ts';
import { PaymentStatus } from './generated/prisma/enums.ts';
import { MockProvider, mockOutcomes } from './mock-provider.ts';
import { issueRefund, refundBody } from './refunds.ts';
import { closeCheckout } from './close-checkout.ts';
import { chargeRenewal } from './renewal-payment.ts';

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
  stripe: PaymentProvider;
  fetchImpl?: typeof fetch;
  rateLimiterFactory?: typeof createRedisRateLimiter;
  now?: () => Date;
  logger?: CheckoutLogger;
}) {
  const mock = stripe instanceof MockProvider ? stripe : undefined;
  if (Boolean(mock) !== Boolean(config.stripeMock))
    throw new Error('Payment provider mode mismatch');
  if (
    mock &&
    (process.env.NODE_ENV === 'production' ||
      !['test', 'development'].includes(config.nodeEnv ?? ''))
  )
    throw new Error('STRIPE_MOCK is available only in test or development');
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
  app.use((req, res, next) => {
    res.once('finish', () => {
      const path: unknown = req.route?.path;
      if (
        typeof path !== 'string' ||
        !(
          path.startsWith('/api/v1/payments') ||
          path.startsWith('/api/v1/admin/payments') ||
          path === '/internal/payments/:orderId'
        )
      )
        return;
      logger.info(
        {
          method: req.method,
          route: path,
          statusCode: res.statusCode,
          userId: req.user?.id,
          correlationId: req.correlationId,
        },
        'Payment API request completed',
      );
    });
    next();
  });
  if (!mock)
    app.post(
      '/api/v1/payments/webhook',
      express.raw({ type: 'application/json', limit: '100kb' }),
      route(async (req, res) => {
        const event = verifyWebhook(req.body, req.get('stripe-signature'), config.webhookSecret);
        try {
          await applyStripeEvent(db, stripe, event, req.correlationId!, logger);
        } catch (error) {
          logger.warn({ correlationId: req.correlationId }, 'Stripe event reconciliation failed');
          throw error;
        }
        res.json({ received: true });
      }),
    );
  app.use(express.json({ limit: '100kb' }));
  app.use(validateRequestData);
  if (mock)
    app.post(
      '/api/v1/payments/mock/complete/:sessionId',
      authenticate({ secret: config.jwtSecret }),
      route(async (req, res) => {
        const session = z
          .string()
          .regex(/^cs_test_mock_[a-f0-9]{64}$/)
          .safeParse(req.params.sessionId);
        const payload = z
          .object({ outcome: z.enum(mockOutcomes) })
          .strict()
          .safeParse(req.body);
        if (!session.success || !payload.success)
          throw new ValidationError('Nieprawidłowa próba płatności testowej');
        const observation = mock.observe(session.data, req.user!.id, payload.data.outcome);
        await applyStripeEvent(db, mock, observation, req.correlationId!, logger);
        res.json({ data: { sessionId: session.data, outcome: payload.data.outcome } });
      }),
    );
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
        data: {
          ...payment.data,
          userId: payment.userId,
          stripeSessionId: payment.stripeSessionId,
          ...payment.internalProof,
        },
      });
    }),
  );
  app.post(
    '/internal/payments/:orderId/renewal',
    requireService,
    allowBodyFields(),
    route(async (req, res) => {
      const status = await chargeRenewal({
        db,
        stripe,
        config,
        orderId: orderId(req.params.orderId),
        correlationId: req.correlationId!,
        fetchImpl,
        now,
      });
      res.set('Cache-Control', 'no-store').json({ data: { status } });
    }),
  );
  app.post(
    '/internal/payments/:orderId/close-checkout',
    requireService,
    route(async (req, res) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new ValidationError('Zamykanie Checkout nie przyjmuje danych w treści');
      const data = await closeCheckout({
        db,
        config,
        stripe,
        orderId: orderId(req.params.orderId),
        correlationId: req.correlationId!,
        fetchImpl,
        now,
        logger,
      });
      res.set('Cache-Control', 'no-store').json({ data });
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
  app.get(
    '/api/v1/payments/:orderId/options',
    authenticate({ secret: config.jwtSecret }),
    route(async (req, res) => {
      const id = orderId(req.params.orderId);
      const order = await loadOrder(config, id, req.correlationId!, fetchImpl ?? fetch);
      if (order.userId !== req.user!.id) throw new ForbiddenError();
      const payment = await db.payment.findUnique({
        where: { orderId: id },
        select: { mandate: { select: { maxTotalPln: true, termsVersion: true } } },
      });
      const eligibility =
        order.renewalSubscriptionId || order.status !== 'PENDING_PAYMENT' || order.cancellation
          ? 'UNAVAILABLE'
          : req.user!.role !== 'CLIENT' || !config.subscriptionCheckoutEnabled || config.stripeMock
            ? 'DISABLED'
            : new Date(order.startDate).getUTCDay() === 1
              ? 'AVAILABLE'
              : 'MONDAY_REQUIRED';
      res.set('Cache-Control', 'no-store').json({
        data: {
          eligibility,
          started: payment !== null,
          recurringConsent: payment?.mandate ? { ...payment.mandate, accepted: true } : null,
        },
      });
    }),
  );
  app.post(
    '/api/v1/admin/payments/:id/refund',
    authenticate({ secret: config.jwtSecret }),
    requireRole('ADMIN'),
    route(async (req, res) => {
      const body = refundBody.safeParse(req.body);
      const paymentId = z.uuid().safeParse(req.params.id);
      const key = z.uuid().safeParse(req.get('Idempotency-Key'));
      if (!body.success || !paymentId.success || !key.success)
        throw new ValidationError(
          'Podaj UUID płatności, Idempotency-Key oraz amountPln albo full: true',
        );
      const result = await issueRefund({
        db,
        stripe,
        paymentId: paymentId.data.toLowerCase(),
        requestKey: key.data.toLowerCase(),
        actorId: req.user!.id,
        amount: 'amountPln' in body.data ? body.data.amountPln : undefined,
        correlationId: req.correlationId!,
        clock: now,
      });
      res.set('Cache-Control', 'no-store');
      res.set('Idempotency-Replayed', String(result.replayed));
      res
        .status(result.data.status === 'PENDING' ? 202 : result.replayed ? 200 : 201)
        .json({ data: result.data });
    }),
  );
  app.get(
    '/api/v1/admin/payments/orders/:orderId',
    authenticate({ secret: config.jwtSecret }),
    requireRole('ADMIN'),
    route(async (req, res) => {
      const data = await adminPaymentByOrder(db, orderId(req.params.orderId));
      res.set('Cache-Control', 'no-store').json({ data });
    }),
  );
  app.post(
    '/api/v1/payments/checkout',
    authenticate({ secret: config.jwtSecret }),
    rateLimiterFactory({ redis, windowMs: 3600000, max: 10, keyPrefix: 'payments:checkout' }),
    route(async (req, res) => {
      const body = checkoutBody.safeParse(req.body);
      if (!body.success)
        throw new ValidationError('Podaj orderId i opcjonalną zgodę na odnowienia');
      if (body.data.recurringConsent && req.user!.role !== 'CLIENT') throw new ForbiddenError();
      const result = await checkout({
        db,
        config,
        stripe,
        userId: req.user!.id,
        orderId: body.data.orderId,
        recurringConsent: body.data.recurringConsent,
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
          route: typeof req.route?.path === 'string' ? req.route.path : undefined,
        },
        'Payment request failed',
      );
    next(error);
  };
  app.use(logFailure);
  app.use(createErrorHandler());
  return app;
}
