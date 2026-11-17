import 'dotenv/config';
import { parseTrustedProxyIps } from '../trusted-proxy.ts';
import { parseLoadTestProfile } from './load-test.ts';

export interface GatewayConfig {
  port: number;
  nodeEnv: string;
  serviceName: string;
  logLevel: string;
  redisUrl: string;
  jwtSecret: string;
  serviceToken: string;
  allowedOrigins: string[];
  jsonBodyLimit: string;
  healthTimeoutMs: number;
  services: Record<string, string>;
  trustedProxyIps?: string[];
  rateLimitProfile?: 'standard' | 'load';
  loadTestId?: string;
}

function required(env: NodeJS.ProcessEnv, key: string, minLength = 1): string {
  const value = env[key]?.trim();
  if (!value || value.length < minLength) {
    throw new Error(`${key} is required and must be at least ${minLength} characters`);
  }
  return value;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return {
    rateLimitProfile: parseLoadTestProfile(env),
    loadTestId: env.NUTRIPLAN_LOAD_TEST_ID,
    port,
    nodeEnv: env.NODE_ENV ?? 'development',
    serviceName: env.SERVICE_NAME ?? 'api-gateway',
    logLevel: env.LOG_LEVEL ?? 'info',
    redisUrl: required(env, 'REDIS_URL'),
    jwtSecret: required(env, 'JWT_SECRET', 32),
    serviceToken: required(env, 'SERVICE_TOKEN', 32),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    jsonBodyLimit: env.JSON_BODY_LIMIT ?? '100kb',
    healthTimeoutMs: Number(env.HEALTH_TIMEOUT_MS ?? 1500),
    trustedProxyIps: parseTrustedProxyIps(env.TRUSTED_PROXY_IPS),
    services: {
      users: env.USERS_SERVICE_URL ?? 'http://users-service:3001',
      menu: env.MENU_SERVICE_URL ?? 'http://menu-service:3002',
      orders: env.ORDERS_SERVICE_URL ?? 'http://orders-service:3003',
      recommendations: env.RECOMMENDATIONS_SERVICE_URL ?? 'http://recommendations-service:3004',
      payments: env.PAYMENTS_SERVICE_URL ?? 'http://payments-service:3005',
      notifications: env.NOTIFICATIONS_SERVICE_URL ?? 'http://notifications-service:3006',
      delivery: env.DELIVERY_SERVICE_URL ?? 'http://delivery-service:3007',
    },
  };
}

export const config = loadGatewayConfig();
