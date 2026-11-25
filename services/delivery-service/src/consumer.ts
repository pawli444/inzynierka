import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { consumeStoredEvent, createSqlAdapter } from '@nutriplan/common';
import { applyOrderEvent, type DeliveryConfig } from './orders.ts';
export const deliveryStreams = [
  'events:order.confirmed',
  'events:order.cancelled',
  'events:order.status.changed',
];
export const deliveryGroup = 'delivery-orders-v1';
const adapters = new WeakMap<Pool, ReturnType<typeof createSqlAdapter>>();
export async function processDeliveryEntry(
  db: Pool,
  redis: Redis,
  config: DeliveryConfig,
  stream: string,
  streamId: string,
  fields: string[],
) {
  let adapter = adapters.get(db);
  if (!adapter) {
    adapter = createSqlAdapter((sql, values) => db.query(sql, values));
    adapters.set(db, adapter);
  }
  return consumeStoredEvent({
    db: adapter,
    redis,
    stream,
    group: deliveryGroup,
    streamId,
    fields,
    handler: async (raw) => {
      if (!deliveryStreams.includes(stream) || `events:${JSON.parse(raw).type}` !== stream)
        throw new Error('Delivery stream mismatch');
      await applyOrderEvent(raw, db, config);
    },
  });
}
