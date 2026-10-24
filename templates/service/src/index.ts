import { Pool } from 'pg';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createServiceApp } from './app.ts';
import { config } from './config/env.ts';

const logger = createLogger({ service: config.serviceName, level: config.logLevel });
const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
const redis = getRedisClient(config.redisUrl, { logger });
const app = createServiceApp({
  config,
  logger,
  readinessCheck: async () => {
    await pool.query('SELECT 1');
    await redis.ping();
  },
});
const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, `${config.serviceName} listening`);
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  logger.info({ signal }, 'Shutting down service');
  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'HTTP server shutdown failed');
    await Promise.allSettled([pool.end(), closeRedisClient()]);
    process.exit(error ? 1 : 0);
  });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
