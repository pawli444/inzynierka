import 'dotenv/config';

export interface UsersConfig {
  bmrFormula?: 'MIFFLIN_ST_JEOR' | 'HARRIS_BENEDICT';
  bcryptRounds: number;
  refreshTokenDays: number;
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

export function loadUsersConfig(env: NodeJS.ProcessEnv = process.env): UsersConfig {
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const bcryptRounds = Number(env.BCRYPT_ROUNDS ?? 12);
  const refreshTokenDays = Number(env.REFRESH_TOKEN_DAYS ?? 7);
  if (!Number.isInteger(bcryptRounds) || bcryptRounds < 12 || bcryptRounds > 16)
    throw new Error('BCRYPT_ROUNDS must be between 12 and 16');
  if (!Number.isInteger(refreshTokenDays) || refreshTokenDays < 1 || refreshTokenDays > 30)
    throw new Error('REFRESH_TOKEN_DAYS must be between 1 and 30');

  const bmrFormula = env.BMR_FORMULA ?? 'MIFFLIN_ST_JEOR';
  if (bmrFormula !== 'MIFFLIN_ST_JEOR' && bmrFormula !== 'HARRIS_BENEDICT')
    throw new Error('Invalid BMR_FORMULA');
  return {
    bmrFormula,
    bcryptRounds,
    refreshTokenDays,
    port,
    serviceName: env.SERVICE_NAME ?? 'users-service',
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
    jsonBodyLimit: env.JSON_BODY_LIMIT ?? '100kb',
  };
}

export const config = loadUsersConfig();
