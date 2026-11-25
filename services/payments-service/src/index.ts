import 'dotenv/config';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createPaymentsDatabase } from './database.ts';
import { loadPaymentsConfig } from './config.ts';
import { createPaymentsApp } from './app.ts';
import { createStripeProvider } from './stripe.ts';
import { MockProvider } from './mock-provider.ts';
import { publishPaymentEvents } from './outbox.ts';
import { reconcilePayments, RECONCILIATION_INTERVAL_MS } from './reconciliation.ts';
import { reconcileRefunds } from './refunds.ts';

const config = loadPaymentsConfig();
const logger = createLogger({ service: 'payments-service' });
const db = createPaymentsDatabase(config.databaseUrl);
const redis = getRedisClient(config.redisUrl, {
  logger,
  enableOfflineQueue: false,
  commandTimeout: 250,
});
const stripe = config.stripeMock
  ? new MockProvider()
  : createStripeProvider(config.stripeSecretKey);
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
let reconciling = false;
const reconcile = async () => {
  if (reconciling) return;
  reconciling = true;
  try {
    const result = await reconcilePayments({ db, stripe, config, logger });
    logger.info(result, 'Payment reconciliation sweep completed');
    await reconcileRefunds(db, stripe);
  } catch {
    logger.error({}, 'Payment reconciliation sweep failed');
  } finally {
    reconciling = false;
  }
};
const reconciliationTimer = setInterval(reconcile, RECONCILIATION_INTERVAL_MS);
reconciliationTimer.unref();
void reconcile();
const shutdown = () => {
  clearInterval(timer);
  clearInterval(reconciliationTimer);
  server.close(async () => {
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(0);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
