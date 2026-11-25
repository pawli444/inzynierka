import 'dotenv/config';
import { createLogger, getRedisClient, closeRedisClient } from '@nutriplan/common';
import { loadRecommendationsConfig } from './config/http.ts';
import { createRecommendationsDatabase } from './database.ts';
import { createRecommendationsApp } from './app.ts';
import { publishPlanEvents } from './outbox.ts';
import { hostname } from 'node:os';
import { createCacheInvalidator } from './plans/cache-invalidation.ts';
import { createOrderProjector } from './plans/order-projection.ts';
import { archiveOldPlans } from './plans/lifecycle.ts';
import { benchmarkJobs } from './benchmark/jobs.ts';

const config = loadRecommendationsConfig();
const logger = createLogger({ service: 'recommendations-service' });
const db = createRecommendationsDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const benchmark = benchmarkJobs(db, redis);
const app = createRecommendationsApp({
  db,
  config,
  redis,
  benchmark,
  cacheMetric: (event) => logger.info({ event: `pool_cache_${event}` }, 'Meal pool cache'),
});
const server = app.listen(config.port, () =>
  logger.info({ port: config.port }, 'recommendations-service listening'),
);
let publishing = false;
const invalidate = createCacheInvalidator(redis, `${hostname()}-${process.pid}`, (message) =>
  logger.warn(message),
);
const projectOrders = createOrderProjector(db, redis, `${hostname()}-${process.pid}`, (error) =>
  logger.warn({ err: error }, 'Order projection remains pending'),
);
let lastArchive = 0;
const timer = setInterval(async () => {
  if (publishing) return;
  publishing = true;
  try {
    await publishPlanEvents(db, redis);
    await invalidate();
    await projectOrders();
  } catch (error) {
    logger.error({ err: error }, 'Plan outbox publication failed');
  } finally {
    publishing = false;
  }
}, 2000);
const archiveTimer = setInterval(async () => {
  if (Date.now() - lastArchive < 3600000) return;
  lastArchive = Date.now();
  try {
    await archiveOldPlans(db);
  } catch (error) {
    lastArchive = 0;
    logger.warn({ err: error }, 'Plan archiving failed');
  }
}, 60000);
archiveTimer.unref();
timer.unref();
const shutdown = () => {
  clearInterval(timer);
  clearInterval(archiveTimer);
  server.close(async () => {
    await benchmark.stop();
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(0);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
