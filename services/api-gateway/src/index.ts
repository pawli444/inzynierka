import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createGatewayApp } from './app.ts';
import { config } from './config/env.ts';

const logger = createLogger({ service: config.serviceName, level: config.logLevel });
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const app = createGatewayApp({ config, redis, logger });
const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'api-gateway listening');
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  logger.info({ signal }, 'Shutting down api-gateway');
  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'HTTP server shutdown failed');
    await closeRedisClient();
    process.exit(error ? 1 : 0);
  });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
