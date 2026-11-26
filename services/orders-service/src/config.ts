export interface OrdersConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  serviceToken: string;
  usersUrl: string;
  recommendationsUrl: string;
  paymentsUrl?: string;
  subscriptionBillingEnabled?: boolean;
  allowedOrigins: string[];
}

export function loadOrdersConfig(env: NodeJS.ProcessEnv = process.env): OrdersConfig {
  const required = (key: string, min = 1) => {
    const value = env[key]?.trim();
    if (!value || value.length < min)
      throw new Error(`${key} is required (minimum ${min} characters)`);
    return value;
  };
  const port = Number(env.PORT ?? 3003);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  return {
    port,
    databaseUrl: required('DATABASE_URL'),
    redisUrl: required('REDIS_URL'),
    jwtSecret: required('JWT_SECRET', 32),
    serviceToken: required('SERVICE_TOKEN', 32),
    usersUrl: env.USERS_SERVICE_URL ?? 'http://localhost:3001',
    recommendationsUrl: env.RECOMMENDATIONS_SERVICE_URL ?? 'http://localhost:3004',
    paymentsUrl: env.PAYMENTS_SERVICE_URL ?? 'http://localhost:3005',
    subscriptionBillingEnabled:
      env.STRIPE_SUBSCRIPTION_CONSENT_TEST === 'true' &&
      ['development', 'test'].includes(env.NODE_ENV ?? 'development'),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((v) => v.trim()),
  };
}
