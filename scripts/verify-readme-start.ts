import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Run only in the disposable, initially empty DinD environment, never against a user's stack.
assert.equal(process.env.NUTRIPLAN_README_FIXTURE, 'isolated-cold-daemon');
assert.equal(spawnSync('docker', ['ps', '-aq'], { encoding: 'utf8' }).stdout.trim(), '');
assert.equal(spawnSync('docker', ['volume', 'ls', '-q'], { encoding: 'utf8' }).stdout.trim(), '');
const started = performance.now();
const env = { ...process.env, COMPOSE_PROJECT_NAME: 'nutriplan-readme-fixture' };
function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { env, stdio: 'inherit', timeout: 1_200_000 });
  if (result.status !== 0 || result.error)
    throw new Error(`README step failed: ${command} ${args[0]}`);
}

async function verifyMockCheckout(token: string) {
  async function api<T>(
    path: string,
    options?: { method: string; status?: number; body?: unknown; idempotencyKey?: string },
  ): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (options?.body !== undefined) headers['content-type'] = 'application/json';
    if (options?.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    const response = await fetch(`http://localhost:8080/api/v1${path}`, {
      method: options?.method ?? 'GET',
      body: options?.body === undefined ? undefined : JSON.stringify(options.body),
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, options?.status ?? 200, `README checkout: ${path}`);
    const payload = (await response.json()) as { data: T };
    return payload.data;
  }

  await api('/users/me/profile', {
    method: 'POST',
    status: 201,
    body: {
      sex: 'MALE',
      birthDate: '1995-06-15',
      heightCm: 180,
      weightKg: 80,
      activityLevel: 'MODERATE',
      goal: 'MAINTENANCE',
      weeklyBudgetPln: 90000,
    },
  });
  const address = await api<{ id: string }>('/users/me/addresses', {
    method: 'POST',
    status: 201,
    body: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
  });
  const weekStart = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const plan = await api<{ id: string; days: Array<{ items: unknown[] }> }>(
    '/meal-plans/generate',
    { method: 'POST', status: 201, body: { weekStart } },
  );
  assert.deepEqual(
    plan.days.map((day) => day.items.length),
    Array(7).fill(5),
  );
  await api(`/meal-plans/${plan.id}/accept`, { method: 'PATCH', body: {} });
  const order = await api<{ id: string; status: string; totalPln: number }>('/orders', {
    method: 'POST',
    status: 201,
    body: { mealPlanId: plan.id, addressId: address.id },
    idempotencyKey: randomUUID(),
  });
  assert.equal(order.status, 'PENDING_PAYMENT');
  const checkout = await api<{ sessionId: string; amountPln: number }>('/payments/checkout', {
    method: 'POST',
    status: 201,
    body: { orderId: order.id },
  });
  assert.match(checkout.sessionId, /^cs_test_mock_[a-f0-9]{64}$/);
  assert.equal(checkout.amountPln, order.totalPln);
  await api(`/payments/mock/complete/${checkout.sessionId}`, {
    method: 'POST',
    body: { outcome: 'success' },
  });
  const payment = await api<{ status: string }>(`/payments/${order.id}`);
  assert.equal(payment.status, 'SUCCEEDED');
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const current = await api<{ status: string }>(`/orders/${order.id}`);
    if (current.status === 'CONFIRMED') return;
    await delay(500);
  }
  throw new Error('The order saga did not confirm the mock payment within 15 seconds');
}

const checks: string[] = [];
let frontend: ReturnType<typeof spawn> | undefined;
let failure: unknown;
try {
  run('./scripts/generate-secrets.sh', []);
  const template = await readFile('.env', 'utf8');
  const envFile = template
    .replace(/^STRIPE_MOCK=false$/m, 'STRIPE_MOCK=true')
    .replace(/^ORS_MOCK=false$/m, 'ORS_MOCK=true');
  assert.match(envFile, /^STRIPE_SECRET_KEY=$/m);
  assert.match(envFile, /^STRIPE_WEBHOOK_SECRET=$/m);
  assert.match(envFile, /^STRIPE_MOCK=true$/m);
  await writeFile('.env', envFile, { mode: 0o600 });
  checks.push('Public env template and local secrets generator with keyless Stripe mock');
  run('make', ['up']);
  run('make', ['seed']);
  const response = await fetch('http://localhost:8080/health');
  assert.ok(response.ok);
  checks.push('Documented make up and make seed; gateway health returns 200');
  const accounts = JSON.parse(await readFile('.demo-accounts.json', 'utf8')) as {
    accounts: Array<{ email: string; password: string; role: string }>;
  };
  let clientToken: string | undefined;
  for (const account of accounts.accounts) {
    const login = await fetch('http://localhost:8080/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
      body: JSON.stringify({ email: account.email, password: account.password }),
    });
    assert.ok(login.ok, `Demo login ${account.role} failed`);
    const body = await login.json();
    assert.equal(body.data.user.role, account.role);
    assert.ok(body.data.accessToken);
    assert.ok(login.headers.has('set-cookie'));
    if (account.role === 'CLIENT') clientToken = body.data.accessToken;
  }
  checks.push(
    'Three demo roles log in through the real gateway/users-service, with JWT and cookies',
  );
  const meals = await fetch('http://localhost:8080/api/v1/meals');
  assert.ok(meals.ok);
  const catalog = await meals.json();
  assert.ok(catalog.data && JSON.stringify(catalog).includes('calories'));
  const docs = await fetch('http://localhost:8080/docs/openapi.json');
  assert.ok(docs.ok);
  assert.equal((await docs.json()).openapi, '3.0.3');
  checks.push('Seeded public menu and aggregated OpenAPI served by the real application');
  assert.ok(clientToken, 'Demo CLIENT access token');
  await verifyMockCheckout(clientToken);
  checks.push('Client generated a 7×5 plan, paid with the local mock and reached CONFIRMED');
  frontend = spawn('make', ['frontend'], { env, stdio: 'ignore' });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (frontend.exitCode !== null) throw new Error('Frontend exited before readiness');
    try {
      const page = await fetch('http://localhost:5173');
      if (page.ok && (await page.text()).includes('/src/main.tsx')) {
        ready = true;
        break;
      }
    } catch {
      /* bounded startup */
    }
    await delay(100);
  }
  assert.ok(ready);
  assert.ok((await fetch('http://localhost:5173/src/main.tsx')).ok);
  assert.ok((await fetch('http://localhost:5173/docs/openapi.json')).ok);
  assert.ok((await fetch('http://localhost:5173/api/v1/meals')).ok);
  checks.push('make frontend serves React entry/module and proxies both API and Swagger');
} catch (error) {
  failure = error;
  // Only the disposable fixture's synthetic configuration is used here.
  // Preserve diagnostics before deleting the stack, redacting even those fixture secrets.
  const logs = spawnSync('docker', ['compose', 'logs', '--no-color', '--tail', '15'], {
    env,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 15_000,
  });
  let diagnostic = `${logs.stdout ?? ''}\n${logs.stderr ?? ''}`;
  for (const line of (await readFile('.env', 'utf8')).split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0 && /PASSWORD|SECRET|TOKEN|KEY/.test(line.slice(0, separator))) {
      const value = line.slice(separator + 1).trim();
      if (value) diagnostic = diagnostic.replaceAll(value, '[redacted fixture secret]');
    }
  }
  console.error(diagnostic.slice(-15_000));
} finally {
  frontend?.kill('SIGTERM');
  run('docker', ['compose', 'down', '--volumes', '--remove-orphans']);
}
const report = {
  task: 'I-135',
  scope:
    'Automated README start in a fresh container and empty nested Docker; not an unfamiliar human or separate physical machine',
  passed: !failure,
  cleanupComplete: true,
  durationMs: performance.now() - started,
  checks,
  failure: failure instanceof Error ? failure.message : failure ? 'Unknown failure' : null,
};
await writeFile('testing/reports/i135-inner.json', JSON.stringify(report, null, 2) + '\n');
if (failure) throw new Error(report.failure ?? 'README start failed');
console.log(JSON.stringify({ passed: true, checks, durationMs: report.durationMs }));
