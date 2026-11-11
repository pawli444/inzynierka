import 'dotenv/config';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createOrdersDatabase } from './database.ts';
import { loadOrdersConfig } from './config.ts';
import { createOrdersApp } from './app.ts';
import { publishOrderEvents } from './outbox.ts';
import { createSagaConsumer } from './saga-consumer.ts';
import { randomUUID } from 'node:crypto';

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
const consumeSaga = createSagaConsumer(db, redis, config, `orders-${randomUUID()}`, () =>
  logger.warn({}, 'Saga message remains pending; inspect PostgreSQL DLQ after retries'),
);
let consuming = false;
const consume = async () => {
  if (consuming) return;
  consuming = true;
  try {
    await consumeSaga();
  } catch {
    logger.warn({}, 'Saga consumer temporarily unavailable');
  } finally {
    consuming = false;
  }
};
const sagaTimer = setInterval(consume, 2000);
sagaTimer.unref();
void consume();
const shutdown = () => {
  clearInterval(timer);
  clearInterval(sagaTimer);
  server.close(async () => {
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(0);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
