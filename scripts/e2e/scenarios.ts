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
    rehearsal: boolean;
  },
) {
  const { api, sql, completeSession, webhookSecret } = harness;
  const admin = {
    email: `admin-${randomUUID()}@example.test`,
    password: `Browser-${randomBytes(16).toString('hex')}Aa1!`,
  };
  const createStaff = async (credentials: typeof admin, role: 'ADMIN' | 'COURIER') => {
    const { data } = await api('/api/v1/auth/register', {
      method: 'POST',
      status: 201,
      body: {
        ...credentials,
        firstName: 'Test',
        lastName: role === 'ADMIN' ? 'Administrator' : 'Kurier',
      },
    });
    const { id } = data.data.user;
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid fixture user');
    sql('users', `UPDATE "User" SET role='${role}' WHERE id='${id}'`);
    return id as string;
  };
  await createStaff(admin, 'ADMIN');
  const courierId = options.rehearsal
    ? await createStaff(
        {
          email: `courier-${randomUUID()}@example.test`,
          password: `Browser-${randomBytes(16).toString('hex')}Aa1!`,
        },
        'COURIER',
      )
    : undefined;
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
  let paymentsCompleted = 0,
    milpGenerations = 0;
  let paidOrderId: string | undefined;
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        (req.url !== '/pay' &&
          !(options.rehearsal && (req.url === '/milp' || req.url === '/seed-route'))) ||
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
      const payload = JSON.parse(body);
      if (req.url === '/milp') {
        if (typeof payload.weekStart !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.weekStart))
          throw new Error('Invalid plan start date');
        const result = await api('/api/v1/meal-plans/generate', {
          method: 'POST',
          token,
          status: 201,
          body: { weekStart: payload.weekStart, algorithm: 'milp' },
        });
        const plan = result.data.data;
        const attempted = plan.inputSnapshot.optimizationAttempts[0]?.algorithm;
        if (plan.algorithm !== 'MILP' || !plan.feasible || attempted !== 'MILP')
          throw new Error('Expected a feasible plan generated with MILP');
        milpGenerations++;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ algorithm: plan.algorithm, feasible: plan.feasible, attempted }));
        return;
      }
      const { orderId } = payload;
      if (typeof orderId !== 'string' || !/^[a-f0-9-]{36}$/.test(orderId))
        throw new Error('Invalid fixture order');
      if (req.url === '/seed-route') {
        if (orderId !== paidOrderId) throw new Error('Expected the paid fixture order');
        const deliveries = sql(
          'delivery',
          `SELECT count(*) FROM "Delivery" WHERE "orderId"='${orderId}' AND status='SCHEDULED' AND address->>'street'='Testowa 1' AND address->>'city'='Warszawa' AND address->>'postalCode'='00-001'`,
        );
        if (deliveries !== '7') {
          res.writeHead(409).end();
          return;
        }
        // ORS_MOCK models the route matrix only. Use coordinates solely for the synthetic address.
        sql(
          'delivery',
          `UPDATE "Delivery" SET longitude=21.0122,latitude=52.2297,"geocodingStatus"='VERIFIED' WHERE "orderId"='${orderId}' AND status='SCHEDULED' AND address->>'street'='Testowa 1' AND address->>'city'='Warszawa' AND address->>'postalCode'='00-001'`,
        );
        res.writeHead(204).end();
        return;
      }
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
      paidOrderId = orderId;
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
      ...(courierId ? { rehearsal: { courierId, inboxUrl: 'http://fixture-inbox:8025' } } : {}),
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
    if (options.rehearsal && milpGenerations !== 1)
      throw new Error('Rehearsal did not exercise exactly one admin MILP request');
    return {
      tests: 3,
      retries: 0,
      paymentsCompleted,
      mealsSeeded: 20,
      browser: 'Chromium',
      playwrightStats: report.stats,
      videosVerified: specs.length,
      applicationResponsesMocked: false,
      ...(options.rehearsal
        ? { rehearsal: { milpGenerations, chat: true, mailpit: true, route: true } }
        : {}),
      artifacts: options.output,
    };
  } finally {
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
  }
}
