import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import type { RouteMapData } from '@nutriplan/contracts';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:4173');
assert.ok(['localhost', '127.0.0.1'].includes(origin.hostname));
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const userId = uuid(300);
const routeId = uuid(301);
const date = new Date().toISOString().slice(0, 10);
const stops: RouteMapData['stops'] = Array.from({ length: 30 }, (_, index) => ({
  sequence: index + 1,
  point: [21 + (index % 6) * 0.008, 52.21 + Math.floor(index / 6) * 0.008],
  address: `Testowa ${index + 1}, Warszawa`,
  estimatedAt: `${date}T08:25:00Z`,
  status: 'ASSIGNED',
}));
const depot: RouteMapData['depot'] = [21.015, 52.198];
const coordinates = [depot, ...stops.map(({ point }) => point), depot];
const base = {
  algorithm: 'NEAREST_NEIGHBOR' as const,
  source: 'MOCK' as const,
  coordinates,
  distanceM: 24_000,
  drivingTimeS: 3200,
};
const comparison = {
  ...base,
  algorithm: 'NEAREST_NEIGHBOR_2OPT' as const,
  coordinates: [
    depot,
    ...coordinates.slice(7, 18).reverse(),
    ...coordinates.slice(1, 7),
    ...coordinates.slice(18),
  ],
  distanceM: 22_100,
};
const browser = await chromium.launch();
const tileOrigins = new Set<string>();
const results: Record<string, unknown>[] = [];
try {
  for (const role of ['COURIER', 'ADMIN'] as const) {
    const context = await browser.newContext({ viewport: { width: 390, height: 840 } });
    await context.addCookies([
      { name: 'csrf_token', value: 'route-map-fixture', url: origin.origin },
    ]);
    const errors: string[] = [];
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === 'https://tile.openstreetmap.org') {
        const referer = (await route.request().allHeaders()).referer;
        if (referer) tileOrigins.add(new URL(referer).origin);
        await route.fulfill({
          contentType: 'image/png',
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z/D/PwAI/wNN9Hny8gAAAABJRU5ErkJggg==',
            'base64',
          ),
        });
        return;
      }
      if (url.origin !== origin.origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const name = url.pathname.replace(/^\/api\/v1/, '');
      const user = {
        id: userId,
        firstName: 'Test',
        lastName: 'User',
        email: 'route@example.test',
        role,
        emailVerified: true,
      };
      const payload: Record<string, unknown> = {
        '/auth/refresh': { accessToken: 'local-fixture-token' },
        '/users/me': { user },
        '/admin/users': [user],
        '/admin/deliveries': stops.map((stop, index) => ({
          id: uuid(index + 1),
          orderId: uuid(index + 101),
          geocodingStatus: 'VERIFIED',
          status: 'SCHEDULED',
          street: stop.address,
          city: 'Warszawa',
        })),
        '/admin/routes/compare': {
          depot,
          stops: stops.map((stop) => ({ ...stop, estimatedAt: null, status: 'SCHEDULED' })),
          paths: [base, comparison],
        },
        [`/routes/${routeId}/map`]: { depot, stops, paths: [base] },
        '/routes/today': {
          route: {
            id: routeId,
            courierId: userId,
            date,
            status: 'PLANNED',
            totalDistanceM: base.distanceM,
            totalDurationS: base.drivingTimeS,
            stopCount: 30,
            departureAt: `${date}T07:00:00Z`,
            estimatedReturnAt: `${date}T10:00:00Z`,
            startedAt: null,
            completedAt: null,
            matrixSource: 'MOCK',
            delaySeconds: 0,
          },
          stops: stops.map((stop, index) => ({
            ...stop,
            id: uuid(index + 40),
            deliveryId: uuid(index + 1),
            orderId: uuid(index + 101),
            deliveryDate: date,
            completedAt: null,
            legDistanceM: 500,
            legDurationS: 90,
            street: stop.address,
            city: 'Warszawa',
            postalCode: '00-001',
            timeWindowFrom: '06:00',
            timeWindowTo: '10:00',
          })),
        },
      };
      if (!(name in payload))
        return route.fulfill({ status: 404, json: { error: 'Unmapped fixture' } });
      await route.fulfill({ json: { data: payload[name] } });
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(new URL(role === 'ADMIN' ? '/admin/routes' : '/courier/route', origin).href);
    const action = page.getByRole('button', {
      name: role === 'ADMIN' ? 'Porównaj NN i 2-opt' : 'Pokaż mapę trasy',
    });
    await action.waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some(
        (button) =>
          !button.disabled &&
          ['Porównaj NN i 2-opt', 'Pokaż mapę trasy'].includes(button.textContent ?? ''),
      ),
    );
    const started = performance.now();
    await action.click();
    await page.waitForFunction(() => document.querySelectorAll('.route-map-pin').length === 31);
    const renderMs = Math.round(performance.now() - started);
    const markers = await page.locator('.route-map-pin').allTextContents();
    assert.deepEqual(markers, ['B', ...stops.map(({ sequence }) => String(sequence))]);
    const lines = await page
      .locator('.route-map .leaflet-overlay-pane path')
      .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')));
    assert.equal(lines.length, role === 'ADMIN' ? 2 : 1);
    if (role === 'ADMIN') assert.notEqual(lines[0], lines[1]);
    const initialStop = page.getByTitle('Przystanek 1', { exact: true });
    await initialStop.evaluate((element: HTMLElement) => element.click());
    const popup = page.locator('.leaflet-popup-content');
    await popup.getByText('Testowa 1, Warszawa').waitFor();
    await popup.getByText(role === 'ADMIN' ? 'Zaplanowana' : 'Przypisana do trasy').waitFor();
    await popup
      .getByText(
        role === 'ADMIN' ? 'ETA pojawi się po zapisaniu trasy' : 'Przyjazd około 08:25 UTC',
      )
      .waitFor();
    await page.getByRole('link', { name: 'OpenStreetMap', exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.deepEqual(errors, []);
    assert.ok(renderMs < 2000, `Map took ${renderMs} ms with 30 stops`);
    results.push({ role, renderMs, stops: markers.length - 1, polylines: lines.length });
    await context.close();
  }
  assert.deepEqual([...tileOrigins], [origin.origin]);
  console.log(JSON.stringify({ passed: true, tileReferrerVerified: true, results }));
} finally {
  await browser.close();
}
