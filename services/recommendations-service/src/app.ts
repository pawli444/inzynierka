import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type Redis from 'ioredis';
import {
  attachApiDocs,
  attachServiceMetrics,
  outboxMetrics,
  apiSecurityHeaders,
  validateRequestData,
  apiCors,
  authenticate,
  allowBodyFields,
  requireOwnership,
  createRedisRateLimiter,
  requestIdMiddleware,
  createErrorHandler,
  notFoundHandler,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  AppError,
} from '@nutriplan/common';
import type { RecommendationsConfig } from './config/http.ts';
import { validateLoadTestConfig } from './config/load-test.ts';
import { generatePlan, manualSelections, type GenerateDependencies } from './plans/generate.ts';
import { getOwnedPlan, listOwnedPlans, deleteDraftPlan } from './plans/repository.ts';
import { createAiRouter } from './ai/routes.ts';
import type { AiProvider } from './ai/groq.ts';
import { createGroqProvider } from './ai/groq.ts';
import { AI_DISCLOSURE } from './ai/context.ts';
import { explainStoredPlan, narratePlan } from './plans/explanation.ts';
import { acceptPlan, currentPlan, validateOrderPlan } from './plans/lifecycle.ts';
import { editDraftPlan, mealAlternatives, undoDraftEdit } from './plans/edit.ts';
import { benchmarkJobs } from './benchmark/jobs.ts';
import { createBenchmarkRouter } from './benchmark/routes.ts';
import { prepareRenewalPlan, renewalPlanBody } from './plans/renewals.ts';

const revision = z.int().nonnegative().max(2_147_483_646);
const lockedItems = z
  .array(z.uuid())
  .max(35)
  .refine((ids) => new Set(ids).size === ids.length);
const reoptimizeInput = z
  .object({
    expectedRevision: revision,
    day: z.int().min(1).max(7).optional(),
    lockedItemIds: lockedItems,
  })
  .strict();
const swapInput = z
  .object({
    expectedRevision: revision,
    mealId: z.uuid(),
    lockedItemIds: lockedItems.optional(),
    preview: z.boolean().optional(),
    expectedPreview: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const undoInput = z.object({ expectedRevision: revision }).strict();

const route =
  (handler: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export function createRecommendationsApp({
  db,
  config,
  redis,
  fetchImpl,
  rateLimiterFactory = createRedisRateLimiter,
  optimize,
  cacheMetric,
  aiProvider,
  benchmark = benchmarkJobs(db, redis),
}: GenerateDependencies & {
  config: RecommendationsConfig;
  redis: Redis;
  aiProvider?: AiProvider;
  benchmark?: ReturnType<typeof benchmarkJobs>;
  rateLimiterFactory?: typeof createRedisRateLimiter;
}) {
  const limitProfile = validateLoadTestConfig(config);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'recommendations-service');
  const metrics = attachServiceMetrics(app, {
    service: 'recommendations-service',
    token: config.serviceToken,
    readOutbox: () => outboxMetrics(db),
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(validateRequestData);
  app.use(createBenchmarkRouter(db, config.jwtSecret, benchmark));
  app.use(
    createAiRouter({ db, config, redis, provider: aiProvider, fetchImpl, rateLimiterFactory }),
  );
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
  const generationDependencies: GenerateDependencies = {
    db,
    config,
    fetchImpl,
    optimize,
    cache: redis,
    cacheMetric,
    observeSolver: (attempt, wallMs) =>
      metrics.observeSolver(
        attempt.algorithm,
        attempt.status,
        attempt.modelVariant ?? 'OTHER',
        wallMs,
      ),
  };
  app.post(
    '/internal/meal-plans/renewal',
    route(async (req, res) => {
      const token = Buffer.from(req.get('X-Service-Token') ?? '');
      const expected = Buffer.from(config.serviceToken);
      if (token.length !== expected.length || !timingSafeEqual(token, expected))
        throw new ForbiddenError();
      const input = renewalPlanBody.safeParse(req.body);
      if (!input.success) throw new ValidationError('Nieprawidłowe dane odnowienia');
      res.json({
        data: await prepareRenewalPlan(generationDependencies, input.data, req.correlationId),
      });
    }),
  );
  app.get(
    '/internal/meal-plans/:id',
    route(async (req, res) => {
      const token = req.get('X-Service-Token') ?? '';
      if (
        Buffer.byteLength(token) !== Buffer.byteLength(config.serviceToken) ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(config.serviceToken))
      )
        throw new ForbiddenError();
      const plan = await db.mealPlan.findUnique({
        where: { id: req.params.id },
        include: { days: { orderBy: { dayOfWeek: 'asc' }, include: { items: true } } },
      });
      if (!plan) throw new NotFoundError('Meal plan not found');
      res.json({ data: plan });
    }),
  );
  app.use('/api/v1/meal-plans', authenticate({ secret: config.jwtSecret }));
  app.get(
    '/api/v1/meal-plans/current',
    route(async (req, res) => {
      res.json({ data: await currentPlan(db, req.user!.id) });
    }),
  );
  app.post(
    '/internal/meal-plans/:id/validate-order',
    route(async (req, res) => {
      const token = req.get('X-Service-Token') ?? '';
      if (
        Buffer.byteLength(token) !== Buffer.byteLength(config.serviceToken) ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(config.serviceToken))
      )
        throw new ForbiddenError();
      const parsed = z
        .object({ userId: z.uuid(), renewalId: z.uuid().optional() })
        .strict()
        .safeParse(req.body);
      if (!parsed.success) throw new ValidationError('Expected userId and optional renewalId');
      res.json({
        data: await validateOrderPlan(
          db,
          config,
          req.params.id,
          parsed.data.userId,
          fetchImpl,
          parsed.data.renewalId,
        ),
      });
    }),
  );
  app.post(
    '/api/v1/meal-plans/generate',
    rateLimiterFactory({
      redis,
      max: limitProfile === 'load' ? 1000000 : 10,
      windowMs: 3600000,
      keyPrefix: 'plan-generation',
      fallbackToMemory: true,
    }),
    route(async (req, res) => {
      const parsed = z
        .object({
          weekStart: z.string(),
          algorithm: z.enum(['milp', 'genetic', 'greedy']).optional(),
          selections: manualSelections.optional(),
        })
        .strict()
        .refine(({ algorithm, selections }) => !(algorithm && selections))
        .safeParse(req.body);
      if (!parsed.success)
        throw new ValidationError('Podaj datę i opcjonalnie algorytm albo posiłki na siedem dni.');
      const plan = await generatePlan(generationDependencies, {
        userId: req.user!.id,
        role: req.user!.role as 'CLIENT' | 'ADMIN' | 'COURIER',
        weekStart: parsed.data.weekStart,
        strategy: parsed.data.algorithm,
        selections: parsed.data.selections,
        correlationId: req.correlationId,
      });
      res.status(201).json({ data: plan });
    }),
  );
  app.get(
    '/api/v1/meal-plans',
    route(async (req, res) => {
      res.json({
        data: await listOwnedPlans(
          db,
          req.user!.id,
          Number(req.query.page ?? 1),
          Number(req.query.limit ?? 20),
        ),
      });
    }),
  );
  app.use(
    '/api/v1/meal-plans/:id',
    requireOwnership(async (req) => {
      const plan = await db.mealPlan.findUnique({
        where: { id: req.params.id },
        select: { userId: true },
      });
      if (!plan) throw new NotFoundError('Meal plan not found');
      return plan.userId;
    }),
  );
  app.get(
    '/api/v1/meal-plans/:id',
    route(async (req, res) => {
      const plan = await getOwnedPlan(db, req.params.id, req.user!.id);
      const undo =
        plan.status === 'DRAFT' &&
        (await db.mealPlanUndo.findFirst({
          where: { planId: plan.id, plan: { status: 'DRAFT', editRevision: plan.editRevision } },
          select: { planId: true },
        }));
      res.json({ data: { ...plan, canUndo: Boolean(undo) } });
    }),
  );
  app.delete(
    '/api/v1/meal-plans/:id',
    allowBodyFields(),
    route(async (req, res) => {
      await deleteDraftPlan(db, req.params.id, req.user!.id);
      res.sendStatus(204);
    }),
  );
  app.patch(
    '/api/v1/meal-plans/:id/accept',
    allowBodyFields(),
    route(async (req, res) => {
      res.json({ data: await acceptPlan(db, config, req.params.id, req.user!.id, fetchImpl) });
    }),
  );
  const editDependencies = { db, config, fetchImpl };
  const editLimiter = rateLimiterFactory({
    redis,
    max: 30,
    windowMs: 3600000,
    keyPrefix: 'plan-edits',
    fallbackToMemory: true,
  });
  app.post(
    '/api/v1/meal-plans/:id/reoptimize',
    editLimiter,
    route(async (req, res) => {
      const parsed = reoptimizeInput.safeParse(req.body);
      if (!parsed.success || !z.uuid().safeParse(req.params.id).success)
        throw new ValidationError(
          'Podaj wersję szkicu, identyfikatory blokad i opcjonalny dzień 1–7.',
        );
      const data = await editDraftPlan(editDependencies, {
        id: req.params.id,
        userId: req.user!.id,
        ...parsed.data,
      });
      res.set('Cache-Control', 'no-store').json({ data });
    }),
  );
  app.get(
    '/api/v1/meal-plans/:id/items/:itemId/alternatives',
    route(async (req, res) => {
      const parsed = z.object({ id: z.uuid(), itemId: z.uuid() }).safeParse(req.params);
      if (!parsed.success) throw new ValidationError('Podaj szkic i pozycję posiłku.');
      const data = await mealAlternatives(editDependencies, {
        ...parsed.data,
        userId: req.user!.id,
      });
      res.set('Cache-Control', 'no-store').json({ data });
    }),
  );
  app.post(
    '/api/v1/meal-plans/:id/items/:itemId/swap',
    editLimiter,
    route(async (req, res) => {
      const parsed = swapInput.safeParse(req.body);
      const params = z.object({ id: z.uuid(), itemId: z.uuid() }).safeParse(req.params);
      if (!parsed.success || !params.success)
        throw new ValidationError('Podaj wersję szkicu, pozycję i nowy posiłek.');
      const { mealId, ...options } = parsed.data;
      const data = await editDraftPlan(editDependencies, {
        ...options,
        id: params.data.id,
        userId: req.user!.id,
        replacement: { itemId: params.data.itemId, mealId },
      });
      res.set('Cache-Control', 'no-store').json({ data });
    }),
  );
  app.post(
    '/api/v1/meal-plans/:id/undo',
    route(async (req, res) => {
      const parsed = undoInput.safeParse(req.body);
      if (!parsed.success || !z.uuid().safeParse(req.params.id).success)
        throw new ValidationError('Podaj identyfikator i wersję szkicu.');
      const data = await undoDraftEdit(editDependencies, {
        id: req.params.id,
        userId: req.user!.id,
        ...parsed.data,
      });
      res.set('Cache-Control', 'no-store').json({ data });
    }),
  );
  const explanationLimiter = rateLimiterFactory({
    redis,
    max: 20,
    windowMs: 3600000,
    keyPrefix: 'ai-messages',
    fallbackToMemory: true,
  });
  app.get(
    '/api/v1/meal-plans/:id/explanation',
    (req, res, next) => {
      if (req.query.narrative === 'true') return explanationLimiter(req, res, next);
      next();
    },
    route(async (req, res) => {
      const plan = await getOwnedPlan(db, req.params.id, req.user!.id);
      const deterministic = explainStoredPlan(plan);
      let narrative: string | null = null;
      if (req.query.narrative === 'true') {
        if (req.query.externalProcessingAccepted !== 'true')
          throw new ValidationError(AI_DISCLOSURE);
        narrative = await narratePlan(deterministic, aiProvider ?? createGroqProvider(), redis);
      }
      res.json({ data: { deterministic, narrative } });
    }),
  );
  app.use(notFoundHandler);
  const availabilityErrors: ErrorRequestHandler = (error, req, res, next) => {
    if (
      error instanceof AppError &&
      ['SERVICE_UNAVAILABLE', 'OPTIMIZER_TIMEOUT'].includes(error.code)
    ) {
      res.status(error.statusCode).json({
        error: {
          code: error.code,
          message: error.message,
          correlationId: req.correlationId ?? null,
        },
      });
      return;
    }
    next(error);
  };
  app.use(availabilityErrors);
  app.use(createErrorHandler());
  return app;
}
