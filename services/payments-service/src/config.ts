export interface PaymentsConfig {
  nodeEnv?: string;
  stripeMock?: boolean;
  subscriptionCheckoutEnabled?: boolean;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  serviceToken: string;
  ordersUrl: string;
  stripeSecretKey: string;
  webhookSecret?: string;
  successUrl: string;
  cancelUrl: string;
  allowedOrigins: string[];
}

export function loadPaymentsConfig(env: NodeJS.ProcessEnv = process.env): PaymentsConfig {
  const required = (key: string, min = 1) => {
    const value = env[key]?.trim();
    if (!value || value.length < min)
      throw new Error(`${key} is required (minimum ${min} characters)`);
    return value;
  };
  const httpUrl = (key: string, fallback?: string) => {
    const raw = env[key]?.trim() || fallback;
    try {
      const url = new URL(raw ?? '');
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash)
        throw new Error();
      return url.toString();
    } catch {
      throw new Error(`${key} must be an HTTP(S) URL without credentials or a fragment`);
    }
  };
  const port = Number(env.PORT ?? 3005);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const nodeEnv = env.NODE_ENV ?? 'development';
  const stripeMock = env.STRIPE_MOCK === 'true';
  if (stripeMock && !['test', 'development'].includes(nodeEnv))
    throw new Error('STRIPE_MOCK is available only in test or development');
  const stripeSecretKey = stripeMock ? '' : required('STRIPE_SECRET_KEY');
  if (!stripeMock && !/^sk_test_[A-Za-z0-9]+$/.test(stripeSecretKey))
    throw new Error('Only a Stripe sk_test_ key is allowed');
  return {
    nodeEnv,
    stripeMock,
    subscriptionCheckoutEnabled:
      env.STRIPE_SUBSCRIPTION_CONSENT_TEST === 'true' &&
      !stripeMock &&
      ['development', 'test'].includes(nodeEnv),
    port,
    databaseUrl: required('DATABASE_URL'),
    redisUrl: required('REDIS_URL'),
    jwtSecret: required('JWT_SECRET', 32),
    serviceToken: required('SERVICE_TOKEN', 32),
    ordersUrl: httpUrl('ORDERS_SERVICE_URL', 'http://localhost:3003'),
    stripeSecretKey,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET?.trim() || undefined,
    successUrl: httpUrl('STRIPE_SUCCESS_URL'),
    cancelUrl: httpUrl('STRIPE_CANCEL_URL'),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((v) => v.trim()),
  };
}
