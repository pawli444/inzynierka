import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:4173');
assert.ok(['localhost', '127.0.0.1'].includes(origin.hostname));
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: 'csrf_token', value: 'entry-fixture', url: origin.origin }]);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/v1/auth/refresh')
      return route.fulfill({ json: { data: { accessToken: 'local-fixture-token' } } });
    if (url.pathname === '/api/v1/users/me')
      return route.fulfill({
        json: {
          data: {
            user: {
              id: '00000000-0000-4000-8000-000000000001',
              firstName: 'Test',
              lastName: 'User',
              email: 'entry@example.test',
              role: 'CLIENT',
              emailVerified: true,
            },
          },
        },
      });
    return route.fulfill({ status: 404, json: { error: 'Unmapped fixture' } });
  });
  const page = await context.newPage();
  const requested: string[] = [];
  const initialAssets = new Map<string, Promise<number>>();
  const errors: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/assets/') && /\.(js|css)$/.test(path))
      initialAssets.set(
        path,
        response.body().then((body) => gzipSync(body).byteLength),
      );
  });
  await page.goto(origin.href);
  await page.getByRole('heading', { name: /Twój tydzień/ }).waitFor();
  await page.getByRole('link', { name: 'Moje konto' }).waitFor();
  const transfers = await Promise.all(initialAssets.values());
  assert.ok(transfers.length > 0);
  const initialGzipBytes = transfers.reduce((sum, bytes) => sum + bytes, 0);
  assert.ok(initialGzipBytes < 300_000, `Initial gzip size: ${initialGzipBytes} bytes`);
  assert.ok(!requested.some((path) => /\/assets\/(MenuPage|RouteMap)-/.test(path)));
  await page.goto(new URL('/admin/routes', origin).href);
  await page.getByRole('heading', { name: 'Brak dostępu' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/403');
  const adminRequests = requested.filter((path) =>
    /\/assets\/(Admin|admin-)|\/api\/v1\/admin\//.test(path),
  );
  assert.deepEqual(adminRequests, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ initialGzipBytes, adminRequests, deniedRedirect: '/403' }));
} finally {
  await browser.close();
}
