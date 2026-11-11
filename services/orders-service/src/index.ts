import 'dotenv/config';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createOrdersDatabase } from './database.ts';
import { loadOrdersConfig } from './config.ts';
import { createOrdersApp } from './app.ts';
import { publishOrderEvents } from './outbox.ts';

const config = loadOrdersConfig();
const logger = createLogger({ service: 'orders-service' });
const db = createOrdersDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const server = createOrdersApp({ db, config }).listen(config.port, () => {
  logger.info({ port: config.port }, 'orders-service listening');
});
let publishing = false;
const timer = setInterval(async () => {
  if (publishing) return;
  publishing = true;
  try {
    await publishOrderEvents(db, redis);
  } catch (error) {
    logger.error({ err: error }, 'Order outbox worker failed');
  } finally {
    publishing = false;
  }
}, 2000);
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
