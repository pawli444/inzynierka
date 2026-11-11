import type Redis from 'ioredis';
import { consumeStoredEvent } from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { applySagaEvent, sagaEventTypes } from './saga.ts';

export const SAGA_GROUP = 'orders-saga-v1';
export function createSagaConsumer(
  db: PrismaClient,
  redis: Redis,
  config: OrdersConfig,
  consumer: string,
  warn: (error: unknown) => void,
  fetchImpl?: typeof fetch,
) {
  return async () => {
    if (process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
    for (const type of sagaEventTypes) {
      const stream = `events:${type}`;
      try {
        await redis.xgroup('CREATE', stream, SAGA_GROUP, '0', 'MKSTREAM');
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      }
      const handle = async (entries: [string, string[]][]) => {
        for (const [streamId, fields] of entries) {
          try {
            await consumeStoredEvent({
              db,
              redis,
              stream,
              group: SAGA_GROUP,
              streamId,
              fields,
              handler: async (raw) => {
                const event = JSON.parse(raw);
                if (event.type !== type) throw new Error('Event type does not match stream');
                await applySagaEvent(db, config, event, { fetchImpl });
              },
            });
          } catch (error) {
            warn(error);
          }
        }
      };
      const claimed = (await redis.xautoclaim(
        stream,
        SAGA_GROUP,
        consumer,
        60000,
        '0-0',
        'COUNT',
        25,
      )) as [string, [string, string[]][], string[]];
      await handle(claimed[1]);
      for (const position of ['0', '>']) {
        const result = (await redis.xreadgroup(
          'GROUP',
          SAGA_GROUP,
          consumer,
          'COUNT',
          25,
          'STREAMS',
          stream,
          position,
        )) as [string, [string, string[]][]][] | null;
        for (const [, entries] of result ?? []) await handle(entries);
      }
    }
  };
}
