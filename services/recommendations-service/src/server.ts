import 'dotenv/config';
import { createLogger, getRedisClient, closeRedisClient } from '@nutriplan/common';
import { loadRecommendationsConfig } from './config/http.ts';
import { createRecommendationsDatabase } from './database.ts';
import { createRecommendationsApp } from './app.ts';
import { publishPlanEvents } from './outbox.ts';
import { hostname } from 'node:os';
import { createCacheInvalidator } from './plans/cache-invalidation.ts';

const config = loadRecommendationsConfig();
const logger = createLogger({ service: 'recommendations-service' });
const db = createRecommendationsDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const app = createRecommendationsApp({
  db,
  config,
  redis,
  cacheMetric: (event) => logger.info({ event: `pool_cache_${event}` }, 'Meal pool cache'),
});
const server = app.listen(config.port, () =>
  logger.info({ port: config.port }, 'recommendations-service listening'),
);
let publishing = false;
const invalidate = createCacheInvalidator(redis, `${hostname()}-${process.pid}`, (message) =>
  logger.warn(message),
);
const timer = setInterval(async () => {
  if (publishing) return;
  publishing = true;
  try {
    await publishPlanEvents(db, redis);
    await invalidate();
  } catch (error) {
    logger.error({ err: error }, 'Plan outbox publication failed');
  } finally {
    publishing = false;
  }
}, 1000);
timer.unref();
const shutdown = () => {
  clearInterval(timer);
  server.close(async () => {
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(0);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
