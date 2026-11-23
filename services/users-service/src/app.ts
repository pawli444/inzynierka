import express from 'express';
import type { Express, Router } from 'express';
import type { Logger } from 'pino';
import {
  attachApiDocs,
  attachServiceMetrics,
  type OutboxMetrics,
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
  createErrorHandler,
  createLogger,
  notFoundHandler,
  requestIdMiddleware,
} from '@nutriplan/common';
import type { UsersConfig } from './config/env.ts';

export function createUsersApp({
  config,
  readinessCheck,
  readOutbox,
  authRouter,
  logger = createLogger(),
}: {
  config: Pick<UsersConfig, 'allowedOrigins' | 'jsonBodyLimit'> &
    Partial<Pick<UsersConfig, 'serviceToken'>>;
  readOutbox?: () => Promise<OutboxMetrics>;
  authRouter?: Router;
  readinessCheck?: () => Promise<void>;
  logger?: Pick<Logger, 'info' | 'error'>;
}): Express {
  const app = express();
  app.disable('x-powered-by');
  // Only the gateway is exposed; it overwrites X-Forwarded-For.
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'users-service');
  attachServiceMetrics(app, { service: 'users-service', token: config.serviceToken, readOutbox });
  app.use(express.json({ limit: config.jsonBodyLimit ?? '100kb' }));
  app.use(validateRequestData);
  app.use((req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      logger.info(
        {
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
          correlationId: req.correlationId,
        },
        'HTTP request',
      );
    });
    next();
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });
  app.get('/health/ready', async (_req, res) => {
    try {
      await readinessCheck?.();
      res.status(200).json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  if (authRouter) app.use(authRouter);
  app.use(notFoundHandler);
  app.use(createErrorHandler({ logger }));
  return app;
}
