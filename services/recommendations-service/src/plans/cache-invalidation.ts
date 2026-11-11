import type Redis from 'ioredis';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import { z } from 'zod';
import { poolUserScope } from './pool-cache.ts';

const STREAMS = ['events:user.profile.updated', 'events:menu.updated'];
const GROUP = 'recommendations-cache-v1';
type Entry = [string, string[]];

export async function invalidatePlanCache(redis: Redis, userId?: string): Promise<number> {
  const patterns = userId
    ? [`recommendations:pool:${poolUserScope(userId)}:*`, `recommendations:preference:${userId}:*`]
    : ['recommendations:pool:*', 'recommendations:preference:*'];
  let removed = 0;
  for (const pattern of patterns) {
    let cursor = '0';
    do {
      const page = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = page[0];
      if (page[1].length) removed += await redis.del(...page[1]);
    } while (cursor !== '0');
  }
  return removed;
}

/** Cache deletion is idempotent. Version checks, not stream delivery, ensure freshness. */
export function createCacheInvalidator(
  redis: Redis,
  consumer: string,
  warn: (message: string) => void = () => undefined,
) {
  async function handle(stream: string, entries: Entry[]) {
    for (const [id, fields] of entries) {
      const offset = fields.indexOf('event');
      let parsed: ReturnType<typeof eventEnvelopeSchema.safeParse> | undefined;
      try {
        parsed = eventEnvelopeSchema.safeParse(JSON.parse(fields[offset + 1]));
      } catch {
        /* poison cache event */
      }
      if (!parsed?.success || `events:${parsed.data.type}` !== stream) {
        warn('Invalid cache event skipped; version checks remain authoritative');
      } else if (parsed.data.type === 'user.profile.updated') {
        const user = z.string().uuid().safeParse(parsed.data.payload.userId);
        if (user.success) await invalidatePlanCache(redis, user.data);
        else warn('Cache event has an invalid userId');
      } else if (parsed.data.type === 'menu.updated') {
        await invalidatePlanCache(redis);
      }
      await redis.xack(stream, GROUP, id);
    }
  }
  return async () => {
    if (process.env.EVENT_CONSUMERS_PAUSED === 'true') return;
    for (const stream of STREAMS) {
      try {
        await redis.xgroup('CREATE', stream, GROUP, '0', 'MKSTREAM');
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      }
      const claimed = (await redis.xautoclaim(
        stream,
        GROUP,
        consumer,
        60000,
        '0-0',
        'COUNT',
        25,
      )) as [string, Entry[], string[]];
      await handle(stream, claimed[1]);
      // Retry this consumer's unacknowledged entries before requesting new ones.
      for (const position of ['0', '>']) {
        const result = (await redis.xreadgroup(
          'GROUP',
          GROUP,
          consumer,
          'COUNT',
          25,
          'STREAMS',
          stream,
          position,
        )) as [string, Entry[]][] | null;
        for (const [key, entries] of result ?? []) await handle(key, entries);
      }
    }
  };
}
