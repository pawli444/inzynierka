import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { Router } from 'express';
import { createUsersDatabase } from '../services/users-service/src/database.ts';
import { createAuthRouter } from '../services/users-service/src/auth/routes.ts';
import { createLoginProtection } from '../services/users-service/src/auth/protection.ts';
import { createUsersApp } from '../services/users-service/src/app.ts';
import { createGatewayApp } from '../services/api-gateway/src/app.ts';
import { runZapBaseline } from './zap-baseline.ts';
import type { UsersConfig } from '../services/users-service/src/config/env.ts';

// Test dependencies only; this script never reads .env or a production DATABASE_URL.
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test';
const databaseTarget = new URL(databaseUrl);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(databaseTarget.hostname) ||
  !databaseTarget.pathname.endsWith('_test')
)
  throw new Error('ZAP smoke requires a local database ending in _test');
const db = createUsersDatabase(databaseUrl);
const redisPrefix = `zap-smoke:${randomUUID()}:`;
const redis = new Redis(
  process.env.TEST_REDIS_URL ?? 'redis://:test-only-password@localhost:6380',
  { keyPrefix: redisPrefix },
);
const userId = randomUUID(),
  password = randomBytes(24).toString('hex'),
  email = `${userId}@zap.example.test`;
const servers: Server[] = [];
const logger = { info() {}, warn() {}, error() {} };
const config: UsersConfig = {
  port: 3001,
  serviceName: 'users-service',
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl,
  redisUrl: '',
  jwtSecret: randomBytes(32).toString('hex'),
  serviceToken: randomBytes(32).toString('hex'),
  allowedOrigins: [],
  jsonBodyLimit: '100kb',
  bcryptRounds: 12,
  refreshTokenDays: 7,
};
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server port');
  return `http://127.0.0.1:${address.port}`;
}
try {
  await db.user.create({
    data: {
      id: userId,
      email,
      firstName: 'Test',
      lastName: 'ZAP',
      passwordHash: await bcrypt.hash(password, 12),
    },
  });
  const router = Router();
  router.use(await createAuthRouter(db, config, logger, createLoginProtection(redis)));
  const users = await listen(createServer(createUsersApp({ config, logger, authRouter: router })));
  const target = await listen(
    createServer(
      createGatewayApp({
        config: {
          ...config,
          healthTimeoutMs: 2000,
          services: {
            users,
            menu: users,
            recommendations: users,
            orders: users,
            payments: users,
            notifications: users,
            delivery: users,
          },
        },
        logger,
        redis,
      }),
    ),
  );
  const summary = await runZapBaseline({
    target,
    authenticated: true,
    output:
      process.env.NUTRIPLAN_ZAP_OUTPUT ??
      `security/zap/reports/smoke-${new Date().toISOString().replaceAll(':', '-')}`,
    env: {
      ...process.env,
      NUTRIPLAN_ZAP_TOKEN: '',
      NUTRIPLAN_ZAP_EMAIL: email,
      NUTRIPLAN_ZAP_PASSWORD: password,
    },
  });
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = summary.highGatePassed ? 0 : 1;
} finally {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await db.refreshToken.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  const keys = await redis.keys(`${redisPrefix}*`);
  if (keys.length) await redis.del(...keys.map((key) => key.slice(redisPrefix.length)));
  await Promise.all([db.$disconnect(), redis.quit()]);
}
