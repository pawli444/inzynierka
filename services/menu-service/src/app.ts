import express, { type Express, type Router } from 'express';
import type { Logger } from 'pino';
import {
  attachApiDocs,
  attachServiceMetrics,
  type OutboxMetrics,
  apiSecurityHeaders,
  validateRequestData,
  verifyUtf8,
  apiCors,
  createErrorHandler,
  createLogger,
  notFoundHandler,
  requestIdMiddleware,
} from '@nutriplan/common';
import type { MenuConfig } from './config/env.ts';

export function createMenuApp({
  config,
  menuRouter,
  readinessCheck,
  readOutbox,
  logger = createLogger(),
}: {
  config: Pick<MenuConfig, 'allowedOrigins' | 'jsonBodyLimit'> &
    Partial<Pick<MenuConfig, 'serviceToken'>>;
  readOutbox?: () => Promise<OutboxMetrics>;
  menuRouter?: Router;
  readinessCheck?: () => Promise<void>;
  logger?: Pick<Logger, 'info' | 'error'>;
}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'menu-service');
  attachServiceMetrics(app, { service: 'menu-service', token: config.serviceToken, readOutbox });
  app.use(
    '/api/v1/admin/meals/import',
    express.text({ type: ['text/csv', 'application/csv'], limit: '1mb', verify: verifyUtf8 }),
  );
  app.use(
    ['/api/v1/admin/meals/import', '/api/v1/admin/meals/import/preview'],
    express.json({ limit: '1mb' }),
  );
  app.use(express.json({ limit: config.jsonBodyLimit }));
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

  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  app.get('/health/ready', async (_req, res) => {
    try {
      await readinessCheck?.();
      res.status(200).json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  if (menuRouter) app.use(menuRouter);
  app.use(notFoundHandler);
  app.use(createErrorHandler({ logger }));
  return app;
}
