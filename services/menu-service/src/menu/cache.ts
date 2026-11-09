import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { getMenuVersion, loadMenuSnapshot, type MenuSnapshot } from './snapshot.ts';

const keyFor = (version: number, availableOnly: boolean) =>
  `menu:snapshot:v${version}:${availableOnly ? 'available' : 'all'}`;

export async function getCachedMenuSnapshot({
  db,
  redis,
  ttlSeconds,
  availableOnly,
  logger,
}: {
  db: PrismaClient;
  redis: Redis;
  ttlSeconds: number;
  availableOnly: boolean;
  logger?: Pick<Logger, 'warn'>;
}): Promise<MenuSnapshot> {
  const version = await getMenuVersion(db);
  const key = keyFor(version, availableOnly);
  try {
    const cached = await redis.get(key);
    if (cached) return JSON.parse(cached) as MenuSnapshot;
  } catch (error) {
    logger?.warn({ err: error }, 'Menu cache read failed; using PostgreSQL');
  }

  const snapshot = await loadMenuSnapshot(db, availableOnly);
  try {
    await redis.set(
      keyFor(snapshot.menuVersion, availableOnly),
      JSON.stringify(snapshot),
      'EX',
      ttlSeconds,
    );
  } catch (error) {
    logger?.warn({ err: error }, 'Menu cache write failed');
  }
  return snapshot;
}

export async function invalidateMenuCache(
  redis: Redis,
  logger?: Pick<Logger, 'warn'>,
): Promise<void> {
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'menu:snapshot:*', 'COUNT', 100);
      cursor = next;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== '0');
  } catch (error) {
    logger?.warn({ err: error }, 'Menu cache invalidation failed; versioned keys remain safe');
  }
}
