import { outboxMetrics } from '@nutriplan/common';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createMenuApp } from './app.ts';
import { config } from './config/env.ts';
import { createMenuDatabase } from './database.ts';
import { createMenuRouter } from './menu/routes.ts';
import { publishMenuEvents } from './outbox.ts';

const logger = createLogger({ service: config.serviceName, level: config.logLevel });
const db = createMenuDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const router = createMenuRouter({ db, redis, config, logger });
const app = createMenuApp({
  config,
  menuRouter: router,
  logger,
  readOutbox: () => outboxMetrics(db),
  readinessCheck: async () => {
    await db.$queryRaw`SELECT 1`;
    await redis.ping();
  },
});

let publishing = false;
const outboxTimer = setInterval(async () => {
  if (publishing) return;
  publishing = true;
  try {
    await publishMenuEvents(db, redis);
  } catch (error) {
    logger.error({ err: error }, 'Menu outbox worker failed');
  } finally {
    publishing = false;
  }
}, 2_000);
outboxTimer.unref();

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'menu-service listening');
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  clearInterval(outboxTimer);
  logger.info({ signal }, 'Shutting down menu-service');
  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'HTTP server shutdown failed');
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(error ? 1 : 0);
  });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
