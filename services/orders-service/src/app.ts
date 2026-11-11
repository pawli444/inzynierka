import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import {
  authenticate,
  createErrorHandler,
  notFoundHandler,
  requestIdMiddleware,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { checkoutBody, createOrder, idempotencyHeader } from './checkout.ts';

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
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
