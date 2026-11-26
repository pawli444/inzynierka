import 'dotenv/config';
import { closeRedisClient, createLogger, getRedisClient } from '@nutriplan/common';
import { createOrdersDatabase } from './database.ts';
import { loadOrdersConfig } from './config.ts';
import { createOrdersApp } from './app.ts';
import { publishOrderEvents } from './outbox.ts';
import { createSagaConsumer } from './saga-consumer.ts';
import { processCancellations } from './cancellations.ts';
import { queueSubscriptionReminders } from './subscriptions.ts';
import { processRenewalCharges, processSubscriptionRenewals } from './subscription-renewals.ts';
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
let cancelling = false;
const cancel = async () => {
  if (cancelling) return;
  cancelling = true;
  try {
    await processCancellations(db, config, fetch, (orderId) =>
      logger.warn({ orderId }, 'Order cancellation awaits verified payment closure'),
    );
  } catch {
    logger.warn({}, 'Order cancellation worker temporarily unavailable');
  } finally {
    cancelling = false;
  }
};
const cancellationTimer = setInterval(cancel, 2000);
cancellationTimer.unref();
void cancel();
let reminding = false;
const renewSubscriptions = async () => {
  if (
    reminding ||
    !config.subscriptionBillingEnabled ||
    process.env.EVENT_CONSUMERS_PAUSED === 'true'
  )
    return;
  reminding = true;
  try {
    await queueSubscriptionReminders(db);
    await processSubscriptionRenewals(db, config, fetch, (subscriptionId) =>
      logger.warn({ subscriptionId }, 'Subscription renewal will retry within its delivery window'),
    );
    await processRenewalCharges(db, config, fetch, (orderId) =>
      logger.warn({ orderId }, 'Renewal payment awaits verified result'),
    );
  } catch {
    logger.warn({}, 'Subscription worker temporarily unavailable');
  } finally {
    reminding = false;
  }
};
const reminderTimer = setInterval(renewSubscriptions, 30_000);
reminderTimer.unref();
void renewSubscriptions();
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
  clearInterval(cancellationTimer);
  clearInterval(reminderTimer);
  server.close(async () => {
    await Promise.allSettled([db.$disconnect(), closeRedisClient()]);
    process.exit(0);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
