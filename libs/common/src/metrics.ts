import { timingSafeEqual } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import type { OutboxMetrics } from './outbox.ts';
import { ForbiddenError } from './errors.ts';

/** Each app owns its registry: tests and multiple app instances cannot share observations. */
export function attachServiceMetrics(
  app: Express,
  {
    service,
    token,
    readOutbox,
  }: { service: string; token?: string; readOutbox?: () => Promise<OutboxMetrics> },
) {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  const requests = new Counter({
    name: 'nutriplan_http_requests_total',
    help: 'Completed HTTP requests, excluding health checks and metrics scrapes.',
    labelNames: ['method', 'route', 'status'] as const,
    registers: [registry],
  });
  const duration = new Histogram({
    name: 'nutriplan_http_request_duration_seconds',
    help: 'HTTP response duration in seconds, including middleware and I/O.',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 12, 20],
    registers: [registry],
  });
  const errors = new Counter({
    name: 'nutriplan_http_errors_total',
    help: 'Completed HTTP responses with status >=400.',
    labelNames: ['status'] as const,
    registers: [registry],
  });
  const solver = new Histogram({
    name: 'nutriplan_solver_duration_seconds',
    help: 'Wall time of each optimization attempt, excluding HTTP admission queue.',
    labelNames: ['algorithm', 'status', 'model_variant'] as const,
    buckets: [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8],
    registers: [registry],
  });
  let collectOutbox = async () => {};
  if (readOutbox) {
    const success = new Gauge({
      name: 'nutriplan_outbox_collection_success',
      help: '1 if the outbox query succeeded during the current scrape, otherwise 0.',
      registers: [registry],
    });
    const events = new Gauge({
      name: 'nutriplan_outbox_events',
      help: 'Outbox event counts by state; NaN when the database cannot be queried.',
      labelNames: ['state'] as const,
      registers: [registry],
    });
    collectOutbox = async () => {
      try {
        const counts = await readOutbox();
        for (const state of ['pending', 'published', 'dead'] as const) {
          if (!Number.isSafeInteger(counts[state]) || counts[state] < 0)
            throw new Error('Invalid outbox count');
        }
        for (const state of ['pending', 'published', 'dead'] as const)
          events.set({ state: state.toUpperCase() }, counts[state]);
        success.set(1);
      } catch {
        for (const state of ['PENDING', 'PUBLISHED', 'DEAD']) events.set({ state }, NaN);
        success.set(0);
      }
    };
  }
  const middleware: RequestHandler = (req, res, next) => {
    if (['/metrics', '/health', '/health/ready'].includes(req.path)) return next();
    const started = process.hrtime.bigint();
    res.once('finish', () => {
      // Route declarations are bounded. Never label with URLs, ids, queries or request bodies.
      const declared: unknown = res.locals.metricsRoute ?? req.route?.path;
      const route = typeof declared === 'string' ? declared : '_unmatched';
      const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'].includes(
        req.method,
      )
        ? req.method
        : 'OTHER';
      const status = String(res.statusCode);
      const labels = { method, route, status };
      requests.inc(labels);
      duration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9);
      if (res.statusCode >= 400) errors.inc({ status });
    });
    next();
  };
  app.use(middleware);
  app.get('/metrics', async (req, res, next) => {
    const incoming = Buffer.from(req.get('Authorization') ?? '');
    const expected = Buffer.from(`Bearer ${token ?? ''}`);
    if (!token || incoming.length !== expected.length || !timingSafeEqual(incoming, expected))
      return next(new ForbiddenError());
    try {
      await collectOutbox();
      const body = await registry.metrics();
      res.set('Content-Type', registry.contentType).set('Cache-Control', 'no-store').send(body);
    } catch (error) {
      next(error);
    }
  });
  return {
    registry,
    observeSolver(algorithm: string, status: string, modelVariant: string, wallTimeMs: number) {
      const boundedAlgorithm = ['MILP', 'GENETIC', 'GREEDY'].includes(algorithm)
        ? algorithm
        : 'OTHER';
      const boundedStatus = [
        'OPTIMAL',
        'FEASIBLE',
        'TIMEOUT',
        'INFEASIBLE',
        'NO_FEASIBLE_PLAN',
        'ERROR',
      ].includes(status)
        ? status
        : 'OTHER';
      const variant = ['ASSIGNMENT', 'SAMPLED_DAY_MENUS_V1'].includes(modelVariant)
        ? modelVariant
        : 'OTHER';
      if (Number.isFinite(wallTimeMs) && wallTimeMs >= 0)
        solver.observe(
          { algorithm: boundedAlgorithm, status: boundedStatus, model_variant: variant },
          wallTimeMs / 1000,
        );
    },
  };
}
