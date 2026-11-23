import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { issueAccessToken } from '@nutriplan/common';
import { createGatewayApp } from '../services/api-gateway/src/app.ts';

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
const userId = '00000000-0000-4000-8000-000000000001';
let upstreamCalls = 0;
const upstream = createServer((req, res) => {
  assert.equal(req.headers['x-user-id'], userId);
  upstreamCalls++;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ data: { id: userId, documentationProbe: true } }));
});
const base = await listen(upstream);
const secret = randomBytes(32).toString('hex');
const app = createGatewayApp({
  config: {
    port: 0,
    redisUrl: 'redis://unused',
    serviceToken: randomBytes(32).toString('hex'),
    nodeEnv: 'test',
    serviceName: 'api-gateway',
    logLevel: 'silent',
    jwtSecret: secret,
    allowedOrigins: [],
    jsonBodyLimit: '100kb',
    healthTimeoutMs: 100,
    services: Object.fromEntries(
      ['users', 'menu', 'recommendations', 'orders', 'payments', 'notifications', 'delivery'].map(
        (name) => [name, base],
      ),
    ),
  },
  redis: { eval: async () => [1, 1000] } as never,
  logger: { error() {}, info() {}, warn() {} },
});
const gateway = createServer(app);
let browser;
try {
  const origin = await listen(gateway);
  browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext();
  const requests: string[] = [];
  const failures: string[] = [];
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text()))
      failures.push(message.text());
  });
  await page.goto(origin + '/docs');
  await page.getByRole('heading', { name: /NutriPlan API/ }).waitFor();
  const operation = page.locator('#operations-default-getProfile');
  await operation.locator('.opblock-summary').click();
  await operation.getByRole('button', { name: 'Try it out', exact: true }).click();
  let response = page.waitForResponse(
    (response) => response.url() === origin + '/api/v1/users/me/profile',
  );
  await operation.getByRole('button', { name: 'Execute', exact: true }).click();
  assert.equal((await response).status(), 401);
  assert.equal(upstreamCalls, 0);
  await page.locator('.auth-wrapper').getByRole('button', { name: 'Authorize' }).click();
  const bearer = page.locator('.auth-container').filter({ hasText: 'bearerAuth' });
  const accessToken = issueAccessToken({ id: userId, role: 'CLIENT' }, secret);
  await bearer.locator('input').fill(accessToken);
  await bearer
    .locator('button')
    .filter({ hasText: /^Authorize$/ })
    .click();
  await bearer.getByRole('button', { name: 'Close', exact: true }).click();
  response = page.waitForResponse(
    (response) => response.url() === origin + '/api/v1/users/me/profile',
  );
  await operation.getByRole('button', { name: 'Execute', exact: true }).click();
  assert.equal((await response).status(), 200);
  assert.equal(upstreamCalls, 1);
  assert.deepEqual(failures, [], 'Browser errors / CSP violations');
  assert.ok(
    requests.every((url) => url.startsWith(origin + '/')),
    'Unexpected external request',
  );
  assert.equal(
    await page.evaluate(
      (token) =>
        [globalThis.localStorage, globalThis.sessionStorage].some((storage) =>
          Object.values(storage).some((value) => String(value).includes(token)),
        ),
      accessToken,
    ),
    false,
    'Swagger must not persist the JWT in browser storage',
  );
  const report = {
    date: new Date().toISOString(),
    passed: true,
    scenario:
      'Real Chromium Swagger UI -> gateway JWT verification -> local controlled upstream; no database',
    withoutToken: 401,
    withToken: 200,
    upstreamCalls,
    cspErrors: failures,
    externalRequests: 0,
    persistedCredentials: false,
  };
  await writeFile(
    new URL('../testing/reports/i133-swagger-browser.json', import.meta.url),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log(
    'I-133 Swagger browser: PASS (401 without JWT, 200 after Authorize, no CSP errors or external requests).',
  );
} finally {
  await browser?.close();
  await close(gateway);
  await close(upstream);
}
