import Redis from 'ioredis';
import type { RedisOptions } from 'ioredis';
import type { Logger } from 'pino';
import { logger as defaultLogger } from './logger.ts';

let sharedClient: Redis | undefined;

type RedisClientOptions = RedisOptions & { logger?: Pick<Logger, 'warn'> };

export function createRedisClient(
  url: string | undefined,
  { logger = defaultLogger, ...options }: RedisClientOptions = {},
): Redis {
  if (!url) throw new Error('REDIS_URL is required');

  const client = new Redis(url, {
    maxRetriesPerRequest: 2,
    retryStrategy: (attempt) => Math.min(attempt * 250, 3000),
    ...options,
  });
  client.on('error', (error) => logger.warn({ err: error }, 'Redis connection error'));
  return client;
}

export function getRedisClient(url = process.env.REDIS_URL, options?: RedisClientOptions): Redis {
  if (!sharedClient) sharedClient = createRedisClient(url, options);
  return sharedClient;
}

export async function closeRedisClient() {
  if (!sharedClient) return;
  const client = sharedClient;
  sharedClient = undefined;
  if (client.status === 'end') return;
  await client.quit();
}
