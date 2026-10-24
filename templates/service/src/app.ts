import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Express } from 'express';
import type { Logger } from 'pino';
import {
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
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.allowedOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: config.jsonBodyLimit ?? '100kb' }));
  app.use(requestIdMiddleware);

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
