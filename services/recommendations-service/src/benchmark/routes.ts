import { Router, type RequestHandler } from 'express';
import { authenticate, paginationMeta, requireRole, ValidationError } from '@nutriplan/common';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';
import type { benchmarkJobs } from './jobs.ts';
import { BENCHMARK_SCENARIOS } from './scenarios.ts';

const scenarioId = z.enum(BENCHMARK_SCENARIOS.map(({ id }) => id));
const algorithm = z.enum(['MILP', 'GENETIC', 'GREEDY']);
const filters = z.object({
  scenarioId: scenarioId.optional(),
  algorithm: algorithm.optional(),
  sessionId: z.uuid().optional(),
});
const route =
  (handler: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export function createBenchmarkRouter(
  db: PrismaClient,
  jwtSecret: string,
  jobs: ReturnType<typeof benchmarkJobs>,
) {
  const router = Router();
  router.use('/api/v1/admin/benchmarks', authenticate({ secret: jwtSecret }), requireRole('ADMIN'));
  router.get(
    '/api/v1/admin/benchmarks',
    route(async (req, res) => {
      const parsed = filters
        .extend({
          page: z.coerce.number().int().min(1).max(10_000).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw new ValidationError('Podaj poprawne filtry i numer strony.');
      const { page, limit, ...where } = parsed.data;
      const [data, total] = await db.$transaction(
        [
          db.benchmarkRun.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit,
            skip: (page - 1) * limit,
            select: {
              id: true,
              sessionId: true,
              scenarioId: true,
              split: true,
              algorithm: true,
              runIndex: true,
              status: true,
              feasible: true,
              timeLimitMs: true,
              solveTimeMs: true,
              objectiveValue: true,
              createdAt: true,
            },
          }),
          db.benchmarkRun.count({ where }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
      res
        .set('Cache-Control', 'no-store')
        .json({ data, meta: paginationMeta({ page, limit, total }) });
    }),
  );
  router.get(
    '/api/v1/admin/benchmarks/summary',
    route(async (req, res) => {
      const parsed = filters.strict().safeParse(req.query);
      if (!parsed.success)
        throw new ValidationError('Podaj poprawny scenariusz, algorytm lub identyfikator sesji.');
      const { scenarioId, algorithm, sessionId: requestedSession } = parsed.data;
      const sessionId =
        requestedSession ??
        (
          await db.benchmarkRun.findFirst({
            where: { scenarioId, algorithm },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { sessionId: true },
          })
        )?.sessionId ??
        null;
      const data = sessionId
        ? await db.$queryRaw<
            Array<{
              algorithm: string;
              runs: number;
              feasibleRuns: number;
              medianSolveTimeMs: number;
              medianObjectiveValue: number | null;
              feasibleRate: number;
            }>
          >`
      SELECT algorithm, count(*)::integer AS runs,
        (count(*) FILTER (WHERE feasible))::integer AS "feasibleRuns",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY "solveTimeMs") AS "medianSolveTimeMs",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY "objectiveValue") FILTER (WHERE feasible)
          AS "medianObjectiveValue",
        (count(*) FILTER (WHERE feasible))::double precision / count(*) AS "feasibleRate"
      FROM "BenchmarkRun" WHERE "sessionId" = ${sessionId}
        ${scenarioId ? Prisma.sql`AND "scenarioId" = ${scenarioId}` : Prisma.empty}
        ${algorithm ? Prisma.sql`AND algorithm = ${algorithm}` : Prisma.empty}
      GROUP BY algorithm ORDER BY algorithm
    `
        : [];
      res.set('Cache-Control', 'no-store').json({ data, meta: { sessionId } });
    }),
  );
  router.post(
    '/api/v1/admin/benchmarks/run',
    route(async (req, res) => {
      const parsed = z.object({ scenarioId }).strict().safeParse(req.body);
      if (!parsed.success)
        throw new ValidationError('Wybierz scenariusz demonstracyjny od S1 do S10.');
      const data = await jobs.start(parsed.data.scenarioId);
      res.status(202).set('Cache-Control', 'no-store').json({ data });
    }),
  );
  router.get(
    '/api/v1/admin/benchmarks/jobs/:id',
    route(async (req, res) => {
      const parsed = z.uuid().safeParse(req.params.id);
      if (!parsed.success) throw new ValidationError('Podaj identyfikator zadania.');
      res
        .set('Cache-Control', 'no-store')
        .json({ data: await jobs.status(parsed.data.toLowerCase()) });
    }),
  );
  return router;
}
