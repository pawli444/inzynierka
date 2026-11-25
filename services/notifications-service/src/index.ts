import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { createLogger, consumerFailureSchemaSql } from '@nutriplan/common';
import { createMailTransport } from './mail.ts';
import { streams, processStreamEntry } from './consumer.ts';
import { migrateNotifications } from './database.ts';
import { createNotificationsApp } from './app.ts';
import { dispatchQueuedNotifications } from './event-jobs.ts';
import { createDeliveryPolicy, sendGridDailyLimit } from './delivery-policy.ts';
const logger = createLogger({ service: 'notifications-service' });
if (
  !process.env.DATABASE_URL ||
  !process.env.REDIS_URL ||
  !process.env.SERVICE_TOKEN ||
  !process.env.JWT_SECRET
)
  throw new Error('Missing notifications configuration');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
// pg-pool removes the broken idle client before emitting this event.
db.on('error', () => logger.warn('Idle PostgreSQL connection lost; the pool will reconnect'));
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
const transport = createMailTransport();
const deliveryPolicy = createDeliveryPolicy(redis, {
  secret: process.env.SERVICE_TOKEN,
  dailyLimit: sendGridDailyLimit(process.env, transport.mode),
});
const consumer = `email-${randomUUID()}`;
await db.query(consumerFailureSchemaSql);
await migrateNotifications(db);
for (const stream of streams) {
  try {
    await redis.xgroup('CREATE', stream, 'notifications-email', '0-0', 'MKSTREAM');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
  }
}
let running = true;
const server = createNotificationsApp({
  db,
  transport,
  serviceToken: process.env.SERVICE_TOKEN,
  pingRedis: () => redis.ping(),
  jwtSecret: process.env.JWT_SECRET,
  usersUrl: process.env.USERS_SERVICE_URL,
  frontendUrl: process.env.FRONTEND_URL,
  deliveryPolicy,
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
}).listen(3006);
let sending = false;
const pumpQueue = async () => {
  if (sending || !running) return;
  sending = true;
  try {
    await dispatchQueuedNotifications(db, transport, process.env.SERVICE_TOKEN!, redis, {
      deliveryPolicy,
    });
  } catch {
    logger.error('Notification queue unavailable; will retry on the next tick');
  } finally {
    sending = false;
  }
};
const queueTimer = setInterval(() => {
  void pumpQueue();
}, 10000);
void pumpQueue();
const handle = async (stream: string, entries: [string, string[]][]) => {
  for (const [id, fields] of entries) {
    try {
      await processStreamEntry(
        redis,
        db,
        transport,
        stream,
        id,
        fields,
        process.env.SERVICE_TOKEN!,
        process.env.FRONTEND_URL ?? 'http://localhost:5173',
      );
    } catch {
      logger.error({ stream, streamId: id }, 'Email delivery failed; entry remains pending');
    }
  }
};
function stop() {
  running = false;
  clearInterval(queueTimer);
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

while (running) {
  if (process.env.EVENT_CONSUMERS_PAUSED === 'true') {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    continue;
  }
  try {
    for (const stream of streams) {
      const reclaimed = (await redis.xautoclaim(
        stream,
        'notifications-email',
        consumer,
        60000,
        '0-0',
        'COUNT',
        20,
      )) as [string, [string, string[]][]];
      await handle(stream, reclaimed[1]);
      const own = (await redis.xreadgroup(
        'GROUP',
        'notifications-email',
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
      'notifications-email',
      consumer,
      'COUNT',
      20,
      'BLOCK',
      1000,
      'STREAMS',
      ...streams,
      ...streams.map(() => '>'),
    )) as [string, [string, string[]][]][] | null;
    for (const [stream, entries] of messages ?? []) await handle(stream, entries);
  } catch {
    logger.error('Email worker unavailable; retrying');
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
while (sending) await new Promise((resolve) => setTimeout(resolve, 50));
await redis.quit();
await db.end();
server.close();
