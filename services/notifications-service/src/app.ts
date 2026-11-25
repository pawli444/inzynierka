import express, { type RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import type { MailTransport } from './mail.ts';
import { notificationBody, sendNotification } from './notifications.ts';
import { z } from 'zod';
import type { DeliveryPolicy } from './delivery-policy.ts';
import { renderTemplate, previewTemplate, templateNameSchema } from './templates.ts';
import {
  enqueueMarketingUpdate,
  marketingPreference,
  preferencesBody,
  preferencesSummary,
  setMarketingPreference,
  unsubscribe,
  unsubscribeBody,
} from './preferences.ts';
import {
  attachApiDocs,
  attachServiceMetrics,
  apiSecurityHeaders,
  apiCors,
  createErrorHandler,
  allowBodyFields,
  validateRequestData,
  requestIdMiddleware,
  notFoundHandler,
  ForbiddenError,
  ValidationError,
  NotFoundError,
  ConflictError,
  authenticate,
  requireRole,
} from '@nutriplan/common';

export function createNotificationsApp({
  db,
  transport,
  serviceToken,
  pingRedis,
  jwtSecret,
  allowedOrigins = [],
  usersUrl = 'http://localhost:3001',
  frontendUrl = 'http://localhost:5173',
  fetchImpl,
  deliveryPolicy,
}: {
  db: Pool;
  transport: MailTransport;
  serviceToken: string;
  pingRedis: () => Promise<unknown>;
  jwtSecret?: string;
  allowedOrigins?: string[];
  usersUrl?: string;
  frontendUrl?: string;
  fetchImpl?: typeof fetch;
  deliveryPolicy?: DeliveryPolicy;
}) {
  if (!serviceToken) throw new Error('SERVICE_TOKEN is required');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(allowedOrigins));
  attachApiDocs(app, 'notifications-service');
  attachServiceMetrics(app, { service: 'notifications-service', token: serviceToken });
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
    validateRequestData,
    route(async (req, res) => {
      const templated = z
        .object({
          to: z.email().max(254),
          template: templateNameSchema.exclude(['MARKETING_UPDATE']),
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
      const template = 'template' in parsed.data ? parsed.data.template : undefined;
      const data = await sendNotification(db, transport, message, serviceToken, {
        deliveryPolicy,
        template,
      });
      res.status(data.status === 'FAILED' ? 502 : 201).json({ data });
    }),
  );
  app.post(
    '/internal/notifications/marketing',
    requireService,
    express.json({ limit: '2kb' }),
    validateRequestData,
    route(async (req, res) => {
      const parsed = z.object({ userId: z.uuid() }).strict().safeParse(req.body);
      if (!parsed.success) throw new ValidationError('Podaj identyfikator odbiorcy');
      const data = await enqueueMarketingUpdate(
        db,
        transport,
        { serviceToken, usersUrl, frontendUrl, fetchImpl },
        parsed.data.userId.toLowerCase(),
      );
      res.status(202).json({ data });
    }),
  );
  const requireUser = authenticate({ secret: jwtSecret ?? '' });
  app.get(
    '/api/v1/users/me/notification-preferences',
    requireUser,
    route(async (req, res) => {
      const preference = await marketingPreference(db, req.user!.id);
      res
        .set('Cache-Control', 'no-store')
        .json({ data: preferencesSummary(preference?.enabled ?? false) });
    }),
  );
  app.patch(
    '/api/v1/users/me/notification-preferences',
    requireUser,
    express.json({ limit: '2kb' }),
    validateRequestData,
    route(async (req, res) => {
      const parsed = preferencesBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError('Możesz zmienić tylko zgodę na nowości');
      await setMarketingPreference(db, req.user!.id, parsed.data.marketingUpdates);
      res
        .set('Cache-Control', 'no-store')
        .json({ data: preferencesSummary(parsed.data.marketingUpdates) });
    }),
  );
  app.post(
    '/api/v1/notifications/unsubscribe',
    express.json({ limit: '2kb' }),
    validateRequestData,
    route(async (req, res) => {
      const parsed = unsubscribeBody.safeParse(req.body);
      if (!parsed.success || !(await unsubscribe(db, serviceToken, parsed.data.token)))
        throw new ValidationError('Link wypisania jest nieprawidłowy lub został wykorzystany');
      res.set('Cache-Control', 'no-store').json({ data: { unsubscribed: true } });
    }),
  );
  app.use(
    '/api/v1/admin/notifications',
    authenticate({ secret: jwtSecret ?? '' }),
    requireRole('ADMIN'),
  );
  app.get(
    '/api/v1/admin/notifications',
    route(async (req, res) => {
      const parsed = z
        .object({
          page: z.coerce.number().int().min(1).max(10000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          status: z
            .enum(['QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED', 'DEAD_LETTER'])
            .optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new ValidationError('Nieprawidłowe filtry powiadomień');
      const { page, limit, status } = parsed.data;
      const client = await db.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const where = 'WHERE ($1::text IS NULL OR "status"=$1)';
        const total = (
          await client.query(`SELECT count(*)::int AS total FROM "Notification" ${where}`, [
            status ?? null,
          ])
        ).rows[0].total;
        const rows = (
          await client.query(
            `SELECT "id","recipient","subject","transport","status","providerId","failureCode","attempts","nextAttemptAt","createdAt","updatedAt" FROM "Notification" ${where} ORDER BY "createdAt" DESC,"id" DESC LIMIT $2 OFFSET $3`,
            [status ?? null, limit, (page - 1) * limit],
          )
        ).rows;
        await client.query('COMMIT');
        res.set('Cache-Control', 'no-store').json({ data: rows, meta: { page, limit, total } });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }),
  );
  app.post(
    '/api/v1/admin/notifications/:id/retry',
    express.json({ limit: '1kb' }),
    validateRequestData,
    allowBodyFields(),
    route(async (req, res) => {
      const parsed = z.uuid().safeParse(req.params.id);
      if (!parsed.success) throw new ValidationError('Nieprawidłowy identyfikator powiadomienia');
      const result = await db.query(
        `UPDATE "Notification" SET "status"='QUEUED',"attempts"=0,
      "nextAttemptAt"=NULL,"failureCode"=NULL,"updatedAt"=CURRENT_TIMESTAMP
      WHERE "id"=$1 AND "status" IN ('FAILED','DEAD_LETTER') AND "encryptedMessage" IS NOT NULL
      AND ("expiresAt" IS NULL OR "expiresAt">CURRENT_TIMESTAMP) RETURNING "id","status"`,
        [parsed.data],
      );
      if (!result.rowCount) {
        if (!(await db.query('SELECT 1 FROM "Notification" WHERE "id"=$1', [parsed.data])).rowCount)
          throw new NotFoundError();
        throw new ConflictError('Tej wiadomości nie można ponowić');
      }
      res.status(202).json({ data: result.rows[0] });
    }),
  );
  app.use(notFoundHandler);
  app.use(createErrorHandler());
  return app;
}
