import { createUsersDatabase } from './database.ts';
import { createAuthRouter } from './auth/routes.ts';
import { publishPendingEvents } from './outbox.ts';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createUsersApp } from './app.ts';
import { config } from './config/env.ts';

const logger = createLogger({ service: config.serviceName, level: config.logLevel });
const db = createUsersDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, { logger });
const app = createUsersApp({
  config,
  authRouter: await createAuthRouter(db, config),
  logger,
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
    await publishPendingEvents(db, redis);
  } catch (error) {
    logger.error({ err: error }, 'Outbox worker failed');
  } finally {
    publishing = false;
  }
}, 1000);
outboxTimer.unref();

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'users-service listening');
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  clearInterval(outboxTimer);
  logger.info({ signal }, 'Shutting down users-service');
  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'HTTP server shutdown failed');
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(error ? 1 : 0);
  });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
