import 'dotenv/config';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const local = join(homedir(), '.local/bin/stripe');
const binary = existsSync(local) ? local : 'stripe';
if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'))
  throw new Error('STRIPE_SECRET_KEY must contain a test key in .env');
const env = {
  ...process.env,
  STRIPE_API_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_DEVICE_NAME: 'nutriplan-local',
  STRIPE_NO_AUTO_UPDATE: '1',
};
if (process.argv.includes('--setup')) {
  const result = spawnSync(binary, ['listen', '--print-secret'], {
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  const secret = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.match(/whsec_[A-Za-z0-9]+/)?.[0];
  if (result.status !== 0 || !secret)
    throw new Error(
      'Stripe CLI could not obtain a webhook secret; check the test key and CLI installation',
    );
  const contents = readFileSync('.env', 'utf8');
  writeFileSync(
    '.env',
    /^STRIPE_WEBHOOK_SECRET=.*$/m.test(contents)
      ? contents.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, `STRIPE_WEBHOOK_SECRET=${secret}`)
      : `${contents.trimEnd()}\nSTRIPE_WEBHOOK_SECRET=${secret}\n`,
    { mode: 0o600 },
  );
  console.log('Local webhook secret saved in .env');
} else {
  const child = spawn(
    binary,
    [
      'listen',
      '--latest',
      '--events',
      'checkout.session.completed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled,charge.refunded,refund.created,refund.updated,refund.failed',
      '--forward-to',
      `http://127.0.0.1:${process.env.GATEWAY_PORT ?? '8080'}/api/v1/payments/webhook`,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const output = (line: string) =>
    process.stdout.write(
      line
        .replace(/whsec_[A-Za-z0-9]+/g, '[webhook secret saved in .env]')
        .replace(/sk_(?:test|live)_[A-Za-z0-9]+/g, '[redacted]') + '\n',
    );
  createInterface({ input: child.stdout }).on('line', output);
  createInterface({ input: child.stderr }).on('line', output);
  child.on('error', () => {
    console.error('Stripe CLI is unavailable');
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
  });
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => child.kill(signal));
}
