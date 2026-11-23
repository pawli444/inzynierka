import { outboxMetrics } from '@nutriplan/common';
import { Router } from 'express';
import { createProfileRouter } from './nutrition/routes.ts';
import { createPasswordRouter } from './auth/passwords.ts';
import { createLoginProtection } from './auth/protection.ts';
import { createUsersDatabase } from './database.ts';
import { cleanupExpiredSessions } from './auth/sessions.ts';
import { createAuthRouter } from './auth/routes.ts';
import { publishPendingEvents } from './outbox.ts';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createUsersApp } from './app.ts';
import { config } from './config/env.ts';

const logger = createLogger({ service: config.serviceName, level: config.logLevel });
const db = createUsersDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const protection = createLoginProtection(redis);
const router = Router();
router.use(await createAuthRouter(db, config, logger, protection));
router.use(createPasswordRouter(db, config, protection));
router.use(createProfileRouter(db, config, logger));
const app = createUsersApp({
  config,
  authRouter: router,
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
    await publishPendingEvents(db, redis);
  } catch (error) {
    logger.error({ err: error }, 'Outbox worker failed');
  } finally {
    publishing = false;
  }
}, 2000);
outboxTimer.unref();

let cleaning = false;
const cleanupTimer = setInterval(async () => {
  if (cleaning) return;
  cleaning = true;
  try {
    await cleanupExpiredSessions(db);
    await db.passwordResetToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  } catch (error) {
    logger.error({ err: error }, 'Session cleanup failed');
  } finally {
    cleaning = false;
  }
}, 3600000);
cleanupTimer.unref();

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'users-service listening');
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  clearInterval(outboxTimer);
  clearInterval(cleanupTimer);
  logger.info({ signal }, 'Shutting down users-service');
  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'HTTP server shutdown failed');
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(error ? 1 : 0);
  });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
