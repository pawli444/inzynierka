import express, { type RequestHandler } from 'express';
import type { Pool } from 'pg';
import {
  attachApiDocs,
  attachServiceMetrics,
  outboxMetrics,
  createSqlAdapter,
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
  authenticate,
  createErrorHandler,
  notFoundHandler,
  requestIdMiddleware,
  ValidationError,
} from '@nutriplan/common';
import { windowSchema } from './orders.ts';
import { createRoutesApi, type DeliveryApiDependencies } from './routes-api.ts';
import { createDeliveryTrackingApi } from './tracking.ts';
export function createDeliveryApp({
  db,
  jwtSecret,
  serviceToken,
  pingRedis,
  apiDependencies,
  allowedOrigins = [],
}: {
  db: Pool;
  jwtSecret: string;
  serviceToken?: string;
  pingRedis: () => Promise<unknown>;
  apiDependencies?: DeliveryApiDependencies;
  allowedOrigins?: string[];
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(allowedOrigins));
  attachApiDocs(app, 'delivery-service');
  attachServiceMetrics(app, {
    service: 'delivery-service',
    token: serviceToken,
    readOutbox: () => outboxMetrics(createSqlAdapter((text, values) => db.query(text, values))),
  });
  app.use(express.json({ limit: '10kb' }));
  app.use(validateRequestData);
  const route =
    (fn: RequestHandler): RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get(
    '/health/ready',
    route(async (_req, res) => {
      try {
        await db.query('SELECT 1');
        await pingRedis();
        res.json({ status: 'ready' });
      } catch {
        res.status(503).json({ status: 'not_ready' });
      }
    }),
  );
  app.use('/api/v1/delivery', authenticate({ secret: jwtSecret }));
  app.get(
    '/api/v1/delivery/preferences',
    route(async (req, res) => {
      const row = (
        await db.query(
          'SELECT "timeWindowFrom","timeWindowTo","timeWindowZone" FROM "DeliveryPreference" WHERE "userId"=$1',
          [req.user!.id],
        )
      ).rows[0];
      res.json({ data: row ?? { timeWindowFrom: '06:00', timeWindowTo: '10:00', timeWindowZone: 'UTC' } });
    }),
  );
  app.patch(
    '/api/v1/delivery/preferences',
    route(async (req, res) => {
      const parsed = windowSchema.safeParse(req.body);
      if (!parsed.success)
        throw new ValidationError('Podaj poprawne godziny HH:MM; początek musi być przed końcem.');
      const { timeWindowFrom, timeWindowTo, timeWindowZone } = parsed.data;
      const row = (
        await db.query(
          'INSERT INTO "DeliveryPreference" ("userId","timeWindowFrom","timeWindowTo","timeWindowZone") VALUES ($1,$2,$3,$4) ON CONFLICT ("userId") DO UPDATE SET "timeWindowFrom"=EXCLUDED."timeWindowFrom","timeWindowTo"=EXCLUDED."timeWindowTo"  ,"timeWindowZone"=EXCLUDED."timeWindowZone" RETURNING "timeWindowFrom","timeWindowTo","timeWindowZone"',
          [req.user!.id, timeWindowFrom, timeWindowTo, timeWindowZone],
        )
      ).rows[0];
      res.json({ data: row });
    }),
  );
  app.use(createRoutesApi(db, jwtSecret, apiDependencies));
  app.use(createDeliveryTrackingApi(db, jwtSecret, apiDependencies?.now));
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
