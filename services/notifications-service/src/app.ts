import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import type { MailTransport } from './mail.ts';
import { notificationBody, sendNotification } from './notifications.ts';
import {
  createErrorHandler,
  requestIdMiddleware,
  notFoundHandler,
  ForbiddenError,
  ValidationError,
} from '@nutriplan/common';

export function createNotificationsApp({
  db,
  transport,
  serviceToken,
  pingRedis,
}: {
  db: Pool;
  transport: MailTransport;
  serviceToken: string;
  pingRedis: () => Promise<unknown>;
}) {
  if (!serviceToken) throw new Error('SERVICE_TOKEN is required');
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet(), requestIdMiddleware);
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
  app.post(
    '/internal/notifications',
    (req, _res, next) => {
      const incoming = Buffer.from(req.get('X-Service-Token') ?? '');
      const expected = Buffer.from(serviceToken);
      if (incoming.length !== expected.length || !timingSafeEqual(incoming, expected))
        return next(new ForbiddenError());
      next();
    },
    express.json({ limit: '100kb' }),
    route(async (req, res) => {
      const parsed = notificationBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError('Nieprawidłowe dane powiadomienia');
      const data = await sendNotification(db, transport, parsed.data);
      res.status(data.status === 'FAILED' ? 502 : 201).json({ data });
    }),
  );
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
