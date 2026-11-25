import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { createLogger, createSqlAdapter, publishOutbox } from '@nutriplan/common';
import { createDeliveryApp } from './app.ts';
import { migrateDelivery } from './database.ts';
import { deliveryGroup, deliveryStreams, processDeliveryEntry } from './consumer.ts';
import { loadOrsConfig } from './ors-config.ts';
import { OrsClient, pointSchema } from './ors-client.ts';
import { geocodePending } from './geocoding.ts';
import { enqueueDeliveryReminders } from './reminders.ts';
if (
  !process.env.DATABASE_URL ||
  !process.env.REDIS_URL ||
  !process.env.JWT_SECRET ||
  !process.env.SERVICE_TOKEN
)
  throw new Error('Missing delivery configuration');
const logger = createLogger({ service: 'delivery-service' }),
  db = new Pool({ connectionString: process.env.DATABASE_URL }),
  redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
db.on('error', () => logger.warn('Idle PostgreSQL connection lost; the pool will reconnect'));
await migrateDelivery(db);
for (const stream of deliveryStreams) {
  try {
    await redis.xgroup('CREATE', stream, deliveryGroup, '0-0', 'MKSTREAM');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
  }
}
const config = {
  serviceToken: process.env.SERVICE_TOKEN,
  ordersUrl: process.env.ORDERS_SERVICE_URL ?? 'http://localhost:3003',
};
const ors = new OrsClient(loadOrsConfig(), redis);
const depot = pointSchema.parse([
  Number(process.env.DEPOT_LNG ?? 21.0122),
  Number(process.env.DEPOT_LAT ?? 52.2297),
]);
const server = createDeliveryApp({
  serviceToken: process.env.SERVICE_TOKEN,
  db,
  jwtSecret: process.env.JWT_SECRET,
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  pingRedis: () => redis.ping(),
  apiDependencies: {
    ...config,
    ors,
    depot,
    usersUrl: process.env.USERS_SERVICE_URL ?? 'http://localhost:3001',
  },
}).listen(3007);
const consumer = `delivery-${randomUUID()}`;
let running = true;
let geocoding = false;
const pumpGeocoding = async () => {
  if (geocoding || !running || process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
  geocoding = true;
  try {
    await geocodePending(db, ors);
  } catch {
    logger.error('Geocoding worker unavailable; will retry');
  } finally {
    geocoding = false;
  }
};
const geocodingTimer = setInterval(() => {
  void pumpGeocoding();
}, 10000);
void pumpGeocoding();
let reminding = false;
const pumpReminders = async () => {
  if (reminding || !running || process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
  reminding = true;
  try {
    await enqueueDeliveryReminders(db);
  } catch {
    logger.error('Delivery reminder worker unavailable; will retry');
  } finally {
    reminding = false;
  }
};
const reminderTimer = setInterval(() => void pumpReminders(), 60_000);
void pumpReminders();
const publicationDb = createSqlAdapter((sql, values) => db.query(sql, values));
let publishing = false;
const pumpOutbox = async () => {
  if (publishing || !running) return;
  publishing = true;
  try {
    await publishOutbox(publicationDb, redis, { logger });
  } catch {
    logger.error('Delivery outbox unavailable; retrying later');
  } finally {
    publishing = false;
  }
};
const outboxTimer = setInterval(() => {
  void pumpOutbox();
}, 2000);
void pumpOutbox();
function stop() {
  running = false;
  clearInterval(geocodingTimer);
  clearInterval(outboxTimer);
  clearInterval(reminderTimer);
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
async function handle(stream: string, entries: [string, string[]][]) {
  for (const [id, fields] of entries) {
    if (!running) return;
    await processDeliveryEntry(db, redis, config, stream, id, fields);
  }
}
while (running) {
  if (process.env.EVENT_CONSUMERS_PAUSED === 'true') {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    continue;
  }
  try {
    for (const stream of deliveryStreams) {
      const reclaimed = (await redis.xautoclaim(
        stream,
        deliveryGroup,
        consumer,
        60000,
        '0-0',
        'COUNT',
        20,
      )) as [string, [string, string[]][]];
      await handle(stream, reclaimed[1]);
      const own = (await redis.xreadgroup(
        'GROUP',
        deliveryGroup,
        consumer,
        'COUNT',
        20,
        'STREAMS',
        stream,
        '0',
      )) as [string, [string, string[]][]][] | null;
      for (const [, entries] of own ?? []) await handle(stream, entries);
    }
    const messages = (await redis.xreadgroup(
      'GROUP',
      deliveryGroup,
      consumer,
      'COUNT',
      20,
      'BLOCK',
      1000,
      'STREAMS',
      ...deliveryStreams,
      ...deliveryStreams.map(() => '>'),
    )) as [string, [string, string[]][]][] | null;
    for (const [stream, entries] of messages ?? []) await handle(stream, entries);
  } catch {
    logger.error('Delivery consumer unavailable; entries remain pending');
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
stop();
while (geocoding || publishing || reminding)
  await new Promise((resolve) => setTimeout(resolve, 50));
await new Promise<void>((resolve) => server.close(() => resolve()));
await redis.quit();
await db.end();
