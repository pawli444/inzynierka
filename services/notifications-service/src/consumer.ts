import type Redis from 'ioredis';
import type { Pool } from 'pg';
import { consumeStoredEvent, createSqlAdapter } from '@nutriplan/common';
import type { MailTransport } from './mail.ts';
import { enqueueDomainEvent, notificationEventTypes, type EventJobConfig } from './event-jobs.ts';
const adapters = new WeakMap<Pool, ReturnType<typeof createSqlAdapter>>();
export const streams = notificationEventTypes.map((type) => `events:${type}`);
export async function processStreamEntry(
  redis: Redis,
  db: Pool,
  transport: MailTransport,
  stream: string,
  id: string,
  fields: string[],
  serviceToken: string,
  frontendUrl: string,
  overrides: Partial<EventJobConfig> = {},
) {
  let adapter = adapters.get(db);
  if (!adapter) {
    adapter = createSqlAdapter((text, values) => db.query(text, values));
    adapters.set(db, adapter);
  }
  await consumeStoredEvent({
    db: adapter,
    redis,
    stream,
    group: 'notifications-email',
    streamId: id,
    fields,
    handler: (raw) => {
      if (`events:${JSON.parse(raw).type}` !== stream)
        throw new Error('Notification stream mismatch');
      return enqueueDomainEvent(raw, db, transport, {
        serviceToken,
        frontendUrl,
        usersUrl: process.env.USERS_SERVICE_URL ?? 'http://localhost:3001',
        ordersUrl: process.env.ORDERS_SERVICE_URL ?? 'http://localhost:3003',
        ...overrides,
      });
    },
  });
}
