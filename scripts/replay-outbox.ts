import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import {
  createRedisClient,
  inspectReplayWindow,
  replayOutboxes,
  AppError,
} from '@nutriplan/common';
import { producerNames, recoveryDatabase, recoveryRedisUrl } from './recovery-config.ts';

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const allowed = ['--apply', '--pause-workers', '--start-workers', '--continue-replay'];
if ([...args].some((arg) => !allowed.includes(arg)) || (!apply && args.size))
  throw new Error(
    'Use no flags for dry run, or --apply [--pause-workers] [--start-workers] [--continue-replay]',
  );
const services = [
  ...producerNames.map((name) => `${name}-service`),
  'notifications-service',
  'delivery-service',
];
const databases = producerNames.map((name) => ({ name, ...recoveryDatabase(name) }));
let redis: ReturnType<typeof createRedisClient> | undefined;
function compose(paused: boolean) {
  const result = spawnSync('docker', ['compose', 'up', '-d', '--no-deps', '--wait', ...services], {
    stdio: 'inherit',
    env: { ...process.env, OUTBOX_PAUSED: String(paused), EVENT_CONSUMERS_PAUSED: String(paused) },
  });
  if (result.status !== 0) throw new Error('Worker reconfiguration failed');
}
function verifyPause(service: string, key: string) {
  const result = spawnSync('docker', ['compose', 'ps', '-q', service], { encoding: 'utf8' });
  const id = result.stdout.trim();
  if (result.status !== 0 || !id || id.includes('\n'))
    throw new Error(`Missing single running instance: ${service}`);
  // Config.Env is inspected in memory; credentials are never printed or written.
  const inspected = spawnSync('docker', ['inspect', '--format', '{{json .Config.Env}}', id], {
    encoding: 'utf8',
  });
  if (inspected.status !== 0 || !(JSON.parse(inspected.stdout) as string[]).includes(`${key}=true`))
    throw new Error(`Pause is not active: ${service} ${key}`);
}
try {
  const sources = databases.map(({ name, db }) => ({ name, db }));
  if (!apply) {
    const plan = await inspectReplayWindow(sources);
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          sources: plan.map(({ source, rows }) => ({ name: source.name, events: rows.length })),
        },
        null,
        2,
      ),
    );
  } else {
    if (args.has('--pause-workers')) compose(true);
    for (const name of producerNames) verifyPause(`${name}-service`, 'OUTBOX_PAUSED');
    for (const name of [
      'recommendations-service',
      'notifications-service',
      'orders-service',
      'delivery-service',
    ])
      verifyPause(name, 'EVENT_CONSUMERS_PAUSED');
    redis = createRedisClient(recoveryRedisUrl(), {
      enableOfflineQueue: false,
      commandTimeout: 5000,
    });
    await redis.ping();
    console.log(
      JSON.stringify(
        await replayOutboxes({
          sources,
          redis,
          publishersPaused: true,
          consumersPaused: true,
          resume: args.has('--continue-replay'),
        }),
        null,
        2,
      ),
    );
    if (args.has('--start-workers')) compose(false);
  }
} catch (error) {
  console.error(
    error instanceof AppError
      ? error.message
      : 'Replay failed. Workers are not automatically resumed after an error.',
  );
  process.exitCode = 1;
} finally {
  await Promise.allSettled(databases.map(({ pool }) => pool.end()));
  if (redis) redis.disconnect();
}
