import 'dotenv/config';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createPaymentsDatabase } from './database.ts';
import { loadPaymentsConfig } from './config.ts';
import { createPaymentsApp } from './app.ts';
import { createStripeClient } from './stripe.ts';
import { publishPaymentEvents } from './outbox.ts';

const config = loadPaymentsConfig();
const logger = createLogger({ service: 'payments-service' });
const db = createPaymentsDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const stripe = createStripeClient(config.stripeSecretKey);
const server = createPaymentsApp({ db, redis, config, stripe, logger }).listen(config.port, () => {
  logger.info({ port: config.port }, 'payments-service listening');
});
let publishing = false;
const timer = setInterval(async () => {
  if (publishing) return;
  publishing = true;
  try {
    await publishPaymentEvents(db, redis);
  } catch {
    logger.error({}, 'Payment outbox worker failed');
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
