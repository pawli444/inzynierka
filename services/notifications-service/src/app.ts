import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import type { MailTransport } from './mail.ts';
import { notificationBody, sendNotification } from './notifications.ts';
import { z } from 'zod';
import { renderTemplate, previewTemplate, templateNameSchema } from './templates.ts';
import {
  createErrorHandler,
  requestIdMiddleware,
  notFoundHandler,
  ForbiddenError,
  ValidationError,
  NotFoundError,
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
  const requireService: RequestHandler = (req, _res, next) => {
    const incoming = Buffer.from(req.get('X-Service-Token') ?? '');
    const expected = Buffer.from(serviceToken);
    if (incoming.length !== expected.length || !timingSafeEqual(incoming, expected))
      return next(new ForbiddenError());
    next();
  };
  app.get(
    '/internal/notifications/preview/:template',
    requireService,
    route(async (req, res) => {
      const parsed = templateNameSchema.safeParse(req.params.template);
      if (!parsed.success) throw new NotFoundError('Nieznany szablon');
      res.set('Cache-Control', 'no-store').json({ data: previewTemplate(parsed.data) });
    }),
  );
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
    requireService,
    express.json({ limit: '100kb' }),
    route(async (req, res) => {
      const templated = z
        .object({
          to: z.email().max(254),
          template: templateNameSchema,
          data: z.record(z.string(), z.unknown()),
        })
        .strict();
      const parsed = z.union([notificationBody, templated]).safeParse(req.body);
      if (!parsed.success) throw new ValidationError('Nieprawidłowe dane powiadomienia');
      let message;
      try {
        message =
          'template' in parsed.data
            ? { to: parsed.data.to, ...renderTemplate(parsed.data.template, parsed.data.data) }
            : parsed.data;
      } catch (error) {
        if (error instanceof z.ZodError) throw new ValidationError('Nieprawidłowe dane szablonu');
        throw error;
      }
      const data = await sendNotification(db, transport, message);
      res.status(data.status === 'FAILED' ? 502 : 201).json({ data });
    }),
  );
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
