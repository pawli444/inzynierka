import type Redis from 'ioredis';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { applyOrderCreated } from './lifecycle.ts';

export function createOrderProjector(
  db: PrismaClient,
  redis: Redis,
  consumer: string,
  warn: (error: unknown) => void,
) {
  const stream = 'events:order.created';
  const group = 'recommendations-orders-v1';
  const handle = async (entries: [string, string[]][]) => {
    for (const [id, fields] of entries) {
      try {
        const offset = fields.indexOf('event');
        if (offset < 0) throw new Error('Missing event envelope');
        await applyOrderCreated(db, JSON.parse(fields[offset + 1]));
        await redis.xack(stream, group, id);
      } catch (error) {
        warn(error);
      } // Keep pending until the projection transaction succeeds.
    }
  };
  return async () => {
    try {
      await redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
    }
    const claimed = (await redis.xautoclaim(
      stream,
      group,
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
        group,
        consumer,
        'COUNT',
        25,
        'STREAMS',
        stream,
        position,
      )) as [string, [string, string[]][]][] | null;
      for (const [, entries] of result ?? []) await handle(entries);
    }
  };
}
