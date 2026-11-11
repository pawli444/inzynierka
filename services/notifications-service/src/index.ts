import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { createLogger, consumerFailureSchemaSql } from '@nutriplan/common';
import { createMailTransport } from './mail.ts';
import { streams, processStreamEntry } from './consumer.ts';
const logger = createLogger({ service: 'notifications-service' });
if (!process.env.DATABASE_URL || !process.env.REDIS_URL || !process.env.SERVICE_TOKEN)
  throw new Error('Missing notifications configuration');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
const transport = createMailTransport();
const consumer = `email-${randomUUID()}`;
await db.query(consumerFailureSchemaSql);
await db.query(
  'CREATE TABLE IF NOT EXISTS "ProcessedEvent" ("eventId" TEXT PRIMARY KEY, "processedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)',
);
await db.query(
  'CREATE INDEX IF NOT EXISTS "ProcessedEvent_processedAt_idx" ON "ProcessedEvent"("processedAt")',
);
for (const stream of streams) {
  try {
    await redis.xgroup('CREATE', stream, 'notifications-email', '0-0', 'MKSTREAM');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
  }
}
let running = true;
const server = createServer(async (_req, res) => {
  try {
    await db.query('SELECT 1');
    await redis.ping();
    res.writeHead(200);
    res.end('{"status":"ready"}');
  } catch {
    res.writeHead(503);
    res.end('{"status":"not_ready"}');
  }
}).listen(3006);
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
await redis.quit();
await db.end();
server.close();
