import pg from 'pg';
import { createSqlAdapter } from '@nutriplan/common';

// These commands interpret the services' PostgreSQL timestamps as UTC,
// independently of the operator's desktop time zone.
process.env.TZ = 'UTC';

export const producerNames = [
  'users',
  'menu',
  'recommendations',
  'orders',
  'payments',
  'delivery',
] as const;
export function recoveryDatabase(name: string, env: NodeJS.ProcessEnv = process.env) {
  if (![...producerNames, 'notifications'].includes(name)) throw new Error('Unknown service');
  const explicit = env[`REPLAY_${name.toUpperCase()}_DATABASE_URL`];
  let url: URL;
  try {
    url = new URL(explicit ?? `postgresql://nutriplan@127.0.0.1/${name}`);
  } catch {
    throw new Error('Invalid recovery database URL');
  }
  if (!explicit) {
    url.port = env.POSTGRES_PORT ?? '5432';
    if (!env.POSTGRES_PASSWORD) throw new Error('POSTGRES_PASSWORD is required');
    url.password = env.POSTGRES_PASSWORD;
  }
  const schema = url.searchParams.get('schema') ?? 'public';
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error('Invalid recovery schema');
  const pool = new pg.Pool({
    connectionString: url.toString(),
    options: `-c search_path=${schema}`,
    connectionTimeoutMillis: 5000,
  });
  return { pool, db: createSqlAdapter((text, values) => pool.query(text, values)) };
}
export function recoveryRedisUrl(env: NodeJS.ProcessEnv = process.env) {
  if (env.REDIS_URL) return env.REDIS_URL;
  if (!env.REDIS_PASSWORD) throw new Error('REDIS_PASSWORD is required');
  const url = new URL('redis://127.0.0.1');
  url.port = env.REDIS_PORT ?? '6379';
  url.password = env.REDIS_PASSWORD;
  return url.toString();
}
