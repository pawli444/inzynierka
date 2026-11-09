import 'dotenv/config';

export interface MenuConfig {
  port: number;
  serviceName: string;
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  serviceToken: string;
  allowedOrigins: string[];
  jsonBodyLimit: string;
  snapshotTtlSeconds: number;
}

function required(
  env: NodeJS.ProcessEnv,
  key: string,
  { minLength = 1 }: { minLength?: number } = {},
): string {
  const value = env[key]?.trim();
  if (!value || value.length < minLength) {
    throw new Error(`${key} is required and must be at least ${minLength} characters`);
  }
  return value;
}

function integerInRange(value: string | undefined, fallback: number, key: string, max: number) {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`${key} must be an integer between 1 and ${max}`);
  }
  return parsed;
}

export function loadMenuConfig(env: NodeJS.ProcessEnv = process.env): MenuConfig {
  return {
    port: integerInRange(env.PORT, 3002, 'PORT', 65535),
    serviceName: env.SERVICE_NAME ?? 'menu-service',
    nodeEnv: env.NODE_ENV ?? 'development',
    logLevel: env.LOG_LEVEL ?? 'info',
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: required(env, 'REDIS_URL'),
    jwtSecret: required(env, 'JWT_SECRET', { minLength: 32 }),
    serviceToken: required(env, 'SERVICE_TOKEN', { minLength: 32 }),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    jsonBodyLimit: env.JSON_BODY_LIMIT ?? '1mb',
    snapshotTtlSeconds: integerInRange(
      env.MENU_SNAPSHOT_TTL_SECONDS,
      300,
      'MENU_SNAPSHOT_TTL_SECONDS',
      86400,
    ),
  };
}

export const config = loadMenuConfig();
