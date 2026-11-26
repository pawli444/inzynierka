import express from 'express';
import type { Express, Request } from 'express';
import { createProxyMiddleware, fixRequestBody, type Options } from 'http-proxy-middleware';
import { ServerResponse } from 'node:http';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import {
  attachApiDocs,
  attachServiceMetrics,
  apiSecurityHeaders,
  validateRequestData,
  verifyUtf8,
  apiCors,
  authenticate,
  createErrorHandler,
  createLogger,
  createRedisRateLimiter,
  notFoundHandler,
  requestIdMiddleware,
} from '@nutriplan/common';
import type { GatewayConfig } from './config/env.ts';
import { trustedProxy } from './trusted-proxy.ts';
import { validateLoadTestConfig } from './config/load-test.ts';

const routes = [
  { prefix: '/api/v1/admin/users', service: 'users' },
  { prefix: '/api/v1/admin/meals', service: 'menu' },
  { prefix: '/api/v1/admin/orders', service: 'orders' },
  { prefix: '/api/v1/admin/payments', service: 'payments' },
  { prefix: '/api/v1/admin/benchmarks', service: 'recommendations' },
  { prefix: '/api/v1/admin/notifications', service: 'notifications' },
  { prefix: '/api/v1/admin/routes', service: 'delivery' },
  { prefix: '/api/v1/admin/deliveries', service: 'delivery' },
  { prefix: '/api/v1/auth', service: 'users' },
  { prefix: '/api/v1/users/me/notification-preferences', service: 'notifications' },
  { prefix: '/api/v1/users', service: 'users' },
  { prefix: '/api/v1/meals', service: 'menu' },
  { prefix: '/api/v1/orders', service: 'orders' },
  { prefix: '/api/v1/subscriptions', service: 'orders' },
  { prefix: '/api/v1/recommendations', service: 'recommendations' },
  { prefix: '/api/v1/meal-plans', service: 'recommendations' },
  { prefix: '/api/v1/ai', service: 'recommendations' },
  { prefix: '/api/v1/payments', service: 'payments' },
  { prefix: '/api/v1/notifications', service: 'notifications' },
  { prefix: '/api/v1/delivery', service: 'delivery' },
  { prefix: '/api/v1/deliveries', service: 'delivery' },
  { prefix: '/api/v1/routes', service: 'delivery' },
] as const;

type GatewayRoute = (typeof routes)[number];
type GatewayRequest = Request & { proxyTarget?: string };

function matchRoute(path: string): GatewayRoute | undefined {
  return routes.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}/`));
}

function isInternalPath(path: string): boolean {
  let decoded = path;
  for (let pass = 0; pass < 4; pass++) {
    if (/(^|[\\/])internal(?:[\\/]|$)/i.test(decoded)) return true;
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return false;
      decoded = next;
    } catch {
      return true;
    }
  }
  // Ambiguous over-encoded paths are never forwarded to another HTTP parser.
  return true;
}

function isPublicRoute(req: Pick<Request, 'path' | 'method'>): boolean {
  const path = req.path;
  if (req.method === 'POST' && path === '/api/v1/payments/webhook') return true;
  if (req.method === 'POST' && path === '/api/v1/notifications/unsubscribe') return true;
  if (req.method === 'OPTIONS') return true;
  if (req.method === 'GET' && path === '/api/v1/users/health') return true;
  if (req.method === 'GET' && path === '/api/v1/users/nutrition-config') return true;
  if (
    req.method === 'POST' &&
    /^\/api\/v1\/auth\/(?:register|login|logout|refresh|password-reset(?:\/request|\/confirm))$/.test(
      path,
    )
  ) {
    return true;
  }
  return req.method === 'GET' && path.startsWith('/api/v1/meals');
}

async function checkServiceHealth(
  name: string,
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ service: string; status: 'ok' | 'unhealthy' | 'unavailable' }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(new URL('/health', baseUrl), { signal: controller.signal });
    return { service: name, status: response.ok ? 'ok' : 'unhealthy' };
  } catch {
    return { service: name, status: 'unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

export function createGatewayApp({
  config,
  redis,
  logger = createLogger({ service: config.serviceName, level: config.logLevel }),
  fetchImpl = fetch,
  rateLimiterFactory = createRedisRateLimiter,
}: {
  config: GatewayConfig;
  redis: Redis;
  logger?: Pick<Logger, 'error' | 'info' | 'warn'>;
  fetchImpl?: typeof fetch;
  rateLimiterFactory?: typeof createRedisRateLimiter;
}): Express {
  const limitProfile = validateLoadTestConfig(config);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustedProxy(config.trustedProxyIps));
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders());
  app.use(apiCors(config.allowedOrigins));
  attachApiDocs(app, 'api-gateway');
  attachServiceMetrics(app, { service: 'api-gateway', token: config.serviceToken });
  const importParser = express.json({ limit: '1mb' });
  const csvParser = express.raw({
    type: ['text/csv', 'application/csv'],
    limit: '1mb',
    verify: verifyUtf8,
  });
  const webhookParser = express.raw({ type: () => true, limit: '100kb' });
  const jsonParser = express.json({ limit: config.jsonBodyLimit ?? '100kb' });
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.path === '/api/v1/payments/webhook')
      return webhookParser(req, res, next);
    if (
      req.method === 'POST' &&
      req.path === '/api/v1/admin/meals/import' &&
      req.is(['text/csv', 'application/csv'])
    )
      return csvParser(req, res, next);
    if (
      req.method === 'POST' &&
      ['/api/v1/admin/meals/import', '/api/v1/admin/meals/import/preview'].includes(req.path)
    )
      return importParser(req, res, next);
    return jsonParser(req, res, next);
  });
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
        'Gateway request',
      );
    });
    next();
  });

  app.get('/health', async (_req, res) => {
    const services = await Promise.all(
      Object.entries(config.services).map(([name, baseUrl]) =>
        checkServiceHealth(name, baseUrl, config.healthTimeoutMs, fetchImpl),
      ),
    );
    const degraded = services.some(({ status }) => status !== 'ok');
    res.status(200).json({ status: degraded ? 'degraded' : 'ok', services });
  });

  const globalRateLimiter = rateLimiterFactory({
    redis,
    windowMs: 15 * 60 * 1000,
    max: limitProfile === 'load' ? 1000000 : 100,
    keyPrefix: 'gateway',
    fallbackToMemory: true,
  });
  const requireAccessToken = authenticate({ secret: config.jwtSecret });

  app.use((req, res, next) => {
    const matchedRoute = matchRoute(req.path);
    if (matchedRoute) res.locals.metricsRoute = matchedRoute.prefix + '/*';
    if (!matchedRoute) return next();
    if (isInternalPath(req.path)) return next();

    delete req.headers['x-user-id'];
    delete req.headers['x-user-role'];
    (req as GatewayRequest).proxyTarget = config.services[matchedRoute.service];
    return globalRateLimiter(req, res, (rateLimitError) => {
      if (rateLimitError) return next(rateLimitError);
      if (isPublicRoute(req)) return next();
      return requireAccessToken(req, res, next);
    });
  });

  const proxyOptions: Options = {
    pathFilter: (path) => Boolean(matchRoute(path)) && !isInternalPath(path),
    router: (req) => (req as typeof req & { proxyTarget?: string }).proxyTarget ?? '',
    changeOrigin: true,
    on: {
      proxyReq(proxyReq, req) {
        const gatewayReq = req as Request;
        proxyReq.removeHeader('Forwarded');
        proxyReq.removeHeader('X-Forwarded-Host');
        proxyReq.removeHeader('X-Real-IP');
        proxyReq.setHeader('X-Forwarded-Proto', gatewayReq.protocol);
        proxyReq.setHeader(
          'X-Forwarded-For',
          gatewayReq.ip ?? gatewayReq.socket.remoteAddress ?? 'unknown',
        );
        proxyReq.setHeader('X-Correlation-Id', gatewayReq.correlationId ?? '');
        if (gatewayReq.user) {
          proxyReq.setHeader('X-User-Id', gatewayReq.user.id);
          proxyReq.setHeader('X-User-Role', gatewayReq.user.role);
        }
        if (Buffer.isBuffer(gatewayReq.body) || typeof gatewayReq.body === 'string') {
          const bytes = Buffer.isBuffer(gatewayReq.body)
            ? gatewayReq.body
            : Buffer.from(gatewayReq.body);
          proxyReq.removeHeader('Transfer-Encoding');
          proxyReq.setHeader('Content-Length', bytes.length);
          proxyReq.write(bytes);
        } else {
          fixRequestBody(proxyReq, gatewayReq);
        }
      },
      error(error, req, res) {
        const correlationId = (req as typeof req & { correlationId?: string }).correlationId;
        logger.warn({ err: error, correlationId }, 'Upstream unavailable');
        if (!(res instanceof ServerResponse) || res.headersSent) return;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Requested service is temporarily unavailable',
              correlationId: correlationId ?? null,
            },
          }),
        );
      },
    },
  };

  const standardProxy = createProxyMiddleware({ ...proxyOptions, proxyTimeout: 5000 });
  const generationProxy = createProxyMiddleware({ ...proxyOptions, proxyTimeout: 12000 });
  const longRequestProxy = createProxyMiddleware({ ...proxyOptions, proxyTimeout: 20000 });
  app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/api\/v1\/meal-plans\/generate\/?$/.test(req.path))
      return generationProxy(req, res, next);
    const narrative =
      req.method === 'GET' &&
      req.query.narrative === 'true' &&
      /^\/api\/v1\/meal-plans\/[^/]+\/explanation\/?$/.test(req.path);
    const routePlanning =
      (req.method === 'POST' && /^\/api\/v1\/admin\/routes\/allocate\/?$/.test(req.path)) ||
      (req.method === 'GET' && /^\/api\/v1\/admin\/routes\/compare\/?$/.test(req.path));
    if (req.path.startsWith('/api/v1/ai/') || narrative || routePlanning)
      return longRequestProxy(req, res, next);
    return standardProxy(req, res, next);
  });
  app.use(notFoundHandler);
  app.use(createErrorHandler({ logger }));
  return app;
}
