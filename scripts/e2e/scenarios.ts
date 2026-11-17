import { createServer } from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { writeFile, readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import type { SystemHarness } from '../security/system-scenarios.ts';
import type { BrowserContext } from './context.ts';
import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter';

export async function runBrowserScenarios(
  harness: SystemHarness,
  options: {
    temporary: string;
    output: string;
    wsEndpoint: string;
  },
) {
  const { api, sql, completeSession, webhookSecret } = harness;
  const admin = {
    email: `admin-${randomUUID()}@example.test`,
    password: `Browser-${randomBytes(16).toString('hex')}Aa1!`,
  };
  const user = (
    await api('/api/v1/auth/register', {
      method: 'POST',
      status: 201,
      body: { ...admin, firstName: 'Test', lastName: 'Administrator' },
    })
  ).data.data.user;
  if (!/^[a-f0-9-]{36}$/.test(user.id)) throw new Error('Invalid fixture user');
  sql('users', `UPDATE "User" SET role='ADMIN' WHERE id='${user.id}'`);
  const token = (await api('/api/v1/auth/login', { method: 'POST', body: admin })).data.data
    .accessToken;
  const profile = (
    await api('/api/v1/users/me/profile', {
      method: 'POST',
      token,
      status: 201,
      body: {
        sex: 'MALE',
        birthDate: '1995-06-15',
        heightCm: 180,
        weightKg: 80,
        activityLevel: 'MODERATE',
        goal: 'MAINTENANCE',
        weeklyBudgetPln: 70000,
      },
    })
  ).data.data;
  const nutrients = {
    calories: Math.round(profile.targetCalories / 5),
    proteinG: Number((profile.targetProteinG / 5).toFixed(2)),
    carbsG: Number((profile.targetCarbsG / 5).toFixed(2)),
    fatG: Number((profile.targetFatG / 5).toFixed(2)),
  };
  if (Object.values(nutrients).some((v) => !Number.isFinite(v))) throw new Error('Invalid targets');
  sql(
    'menu',
    `INSERT INTO "Ingredient" (code,name,"caloriesPer100g","proteinPer100g","carbsPer100g","fatPer100g",source) VALUES ('system-base','Składnik testowy',${nutrients.calories},${nutrients.proteinG},${nutrients.carbsG},${nutrients.fatG},'isolated-browser-test')`,
  );
  for (const category of ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'])
    for (let variant = 0; variant < 4; variant++)
      await api('/api/v1/admin/meals', {
        method: 'POST',
        token,
        status: 201,
        body: {
          name: `${category} test ${variant}`,
          description: 'Posiłek izolowanego testu przeglądarkowego.',
          category,
          ...nutrients,
          pricePln: 1000,
          weightG: 100,
          ingredients: [{ code: 'system-base', amountG: 100 }],
        },
      });

  // Host-only controller. The browser cannot reach it; no production test endpoint exists.
  const controlToken = randomBytes(32).toString('hex');
  let paymentsCompleted = 0;
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/pay' ||
        req.headers.authorization !== `Bearer ${controlToken}`
      ) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 256) throw new Error('Oversized fixture request');
      }
      const { orderId } = JSON.parse(body);
      if (typeof orderId !== 'string' || !/^[a-f0-9-]{36}$/.test(orderId))
        throw new Error('Invalid fixture order');
      const sessionId = sql(
        'payments',
        `SELECT "stripeSessionId" FROM "Payment" WHERE "orderId"='${orderId}'`,
      );
      if (!/^cs_test_[a-f0-9]{32}$/.test(sessionId)) throw new Error('Invalid fixture session');
      const session = completeSession(sessionId);
      const raw = JSON.stringify({
        id: 'evt_browser_' + randomUUID(),
        object: 'event',
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        type: 'checkout.session.completed',
        data: { object: session },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = `t=${timestamp},v1=${createHmac('sha256', webhookSecret).update(`${timestamp}.${raw}`).digest('hex')}`;
      await api('/api/v1/payments/webhook', {
        method: 'POST',
        raw,
        headers: { 'Stripe-Signature': signature },
      });
      paymentsCompleted++;
      res.setHeader('Content-Type', 'application/json');
      res.end('{}');
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Controller did not bind');
    const context: BrowserContext = {
      wsEndpoint: options.wsEndpoint,
      admin,
      controlToken,
      controlUrl: `http://127.0.0.1:${address.port}`,
    };
    const contextPath = join(options.temporary, 'browser-context.json');
    await writeFile(contextPath, JSON.stringify(context), { mode: 0o600 });
    const code = await new Promise<number | null>((done, reject) => {
      const child = spawn(process.execPath, [resolve('node_modules/playwright/cli.js'), 'test'], {
        stdio: 'inherit',
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NUTRIPLAN_E2E_CONTEXT: contextPath,
          NUTRIPLAN_E2E_OUTPUT: options.output,
        },
      });
      child.on('error', reject);
      child.on('exit', done);
    });
    if (code !== 0) throw new Error(`Playwright failed (${code}); inspect the local HTML report`);
    const report: JSONReport = JSON.parse(
      await readFile(join(options.output, 'playwright.json'), 'utf8'),
    );
    const collect = (suites: JSONReportSuite[]): JSONReportSuite['specs'] =>
      suites.flatMap((suite) => [...suite.specs, ...collect(suite.suites ?? [])]);
    const specs = collect(report.suites);
    if (
      report.errors.length ||
      report.stats.expected !== 3 ||
      report.stats.unexpected ||
      report.stats.skipped ||
      report.stats.flaky ||
      specs.length !== 3
    )
      throw new Error('Expected exactly three passing browser scenarios without skips or retries');
    for (const spec of specs) {
      const [test] = spec.tests,
        [result] = test.results;
      if (
        spec.tests.length !== 1 ||
        test.results.length !== 1 ||
        result.status !== 'passed' ||
        result.retry !== 0
      )
        throw new Error('Invalid browser scenario result');
      const video = result.attachments.find((item) => item.name === 'video');
      if (!video?.path || !(await stat(video.path)).size)
        throw new Error('Missing recorded browser video');
    }
    if (paymentsCompleted !== 1)
      throw new Error('Browser did not complete exactly one real payment saga');
    return {
      tests: 3,
      retries: 0,
      paymentsCompleted,
      mealsSeeded: 20,
      browser: 'Chromium',
      playwrightStats: report.stats,
      videosVerified: specs.length,
      applicationResponsesMocked: false,
      artifacts: options.output,
    };
  } finally {
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
  }
}
