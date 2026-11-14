import express from 'express';
import type { Express } from 'express';
import type { Logger } from 'pino';
import {
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
  createErrorHandler,
  createLogger,
  notFoundHandler,
  requestIdMiddleware,
} from '@nutriplan/common';
import type { ServiceConfig } from './config/env.ts';

export function createServiceApp({
  config,
  readinessCheck,
  logger = createLogger(),
}: {
  config: Pick<ServiceConfig, 'allowedOrigins' | 'jsonBodyLimit'>;
  readinessCheck: () => Promise<void>;
  logger?: Pick<Logger, 'info' | 'error'>;
}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  app.use(express.json({ limit: config.jsonBodyLimit ?? '100kb' }));
  app.use(validateRequestData);

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });
  app.get('/health/ready', async (_req, res) => {
    try {
      await readinessCheck();
      res.status(200).json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler({ logger }));
  return app;
}
