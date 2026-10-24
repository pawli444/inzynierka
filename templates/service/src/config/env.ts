import 'dotenv/config';

export interface ServiceConfig {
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
}

function required(env: NodeJS.ProcessEnv, key: string, minLength = 1): string {
  const value = env[key]?.trim();
  if (!value || value.length < minLength) {
    throw new Error(`${key} is required and must be at least ${minLength} characters`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const port = Number(env.PORT ?? '{{SERVICE_PORT}}');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return {
    port,
    serviceName: env.SERVICE_NAME ?? '{{SERVICE_NAME}}',
    nodeEnv: env.NODE_ENV ?? 'development',
    logLevel: env.LOG_LEVEL ?? 'info',
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: required(env, 'REDIS_URL'),
    jwtSecret: required(env, 'JWT_SECRET', 32),
    serviceToken: required(env, 'SERVICE_TOKEN', 32),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    jsonBodyLimit: env.JSON_BODY_LIMIT ?? '100kb',
  };
}

export const config = loadConfig();
