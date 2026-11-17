// Runs before imports in each Jest project. Never load the developer's .env.
process.env.NODE_ENV = 'test';
process.env.DOTENV_CONFIG_PATH = '/nonexistent/nutriplan-test.env';
for (const key of [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'SENDGRID_API_KEY',
  'GROQ_API_KEY',
  'ORS_API_KEY',
  'JWT_SECRET',
  'SERVICE_TOKEN',
  'DATABASE_URL',
  'REDIS_URL',
  'CACHE_MEASUREMENT_OUT',
])
  delete process.env[key];
process.env.EMAIL_TRANSPORT = 'noop';
process.env.LOG_LEVEL = 'silent';
