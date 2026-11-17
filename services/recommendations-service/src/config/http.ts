import { parseLoadTestProfile } from './load-test.ts';
export interface RecommendationsConfig {
  nodeEnv?: string;
  rateLimitProfile?: 'standard' | 'load';
  loadTestId?: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  serviceToken: string;
  usersUrl: string;
  menuUrl: string;
  allowedOrigins: string[];
}
export function loadRecommendationsConfig(
  env: NodeJS.ProcessEnv = process.env,
): RecommendationsConfig {
  const required = (key: string, minimum = 1) => {
    const value = env[key]?.trim();
    if (!value || value.length < minimum)
      throw new Error(`${key} is required (minimum ${minimum} characters)`);
    return value;
  };
  const port = Number(env.PORT ?? 3004);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    rateLimitProfile: parseLoadTestProfile(env),
    loadTestId: env.NUTRIPLAN_LOAD_TEST_ID,
    port,
    databaseUrl: required('DATABASE_URL'),
    redisUrl: required('REDIS_URL'),
    jwtSecret: required('JWT_SECRET', 32),
    serviceToken: required('SERVICE_TOKEN', 32),
    usersUrl: env.USERS_SERVICE_URL ?? 'http://localhost:3001',
    menuUrl: env.MENU_SERVICE_URL ?? 'http://localhost:3002',
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((value) => value.trim()),
  };
}
