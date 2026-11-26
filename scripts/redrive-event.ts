import 'dotenv/config';
import { createRedisClient, redriveDeadLetter, AppError } from '@nutriplan/common';
import { recoveryDatabase, recoveryRedisUrl } from './recovery-config.ts';

const [service, key, flag] = process.argv.slice(2);
if (
  !['recommendations', 'notifications', 'orders', 'payments', 'delivery'].includes(service) ||
  !key ||
  (flag && flag !== '--apply')
)
  throw new Error(
    'Usage: npm run events:redrive -- <recommendations|notifications|orders|payments|delivery> <failure-key> [--apply]',
  );
const { pool, db } = recoveryDatabase(service);
let redis: ReturnType<typeof createRedisClient> | undefined;
try {
  if (flag === '--apply') {
    redis = createRedisClient(recoveryRedisUrl(), {
      enableOfflineQueue: false,
      commandTimeout: 5000,
    });
    await redis.ping();
    console.log(JSON.stringify({ streamId: await redriveDeadLetter(db, redis, key) }));
  } else {
    console.log(
      JSON.stringify({
        dryRun: true,
        data: (
          await pool.query(
            'SELECT key, "eventId", stream, "consumerGroup", attempts, status, "lastError" FROM "ConsumerFailure" WHERE key=$1',
            [key],
          )
        ).rows,
      }),
    );
  }
} catch (error) {
  console.error(
    error instanceof AppError ? error.message : 'Redrive failed; inspect the retained DLQ entry.',
  );
  process.exitCode = 1;
} finally {
  await pool.end();
  if (redis) redis.disconnect();
}
