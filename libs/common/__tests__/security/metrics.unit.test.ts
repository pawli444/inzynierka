import express from 'express';
import request from 'supertest';
import { attachServiceMetrics } from '../../src/metrics.ts';
import { createErrorHandler } from '../../src/errors.ts';

const token = 'metrics-unit-fixture-token';
function fixture(readOutbox?: () => Promise<{ pending: number; published: number; dead: number }>) {
  const app = express();
  const metrics = attachServiceMetrics(app, { service: 'fixture', token, readOutbox });
  app.use(express.json());
  app.get('/items/:id', (_req, res) => res.json({ ok: true }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/items', (_req, res) => res.sendStatus(201));
  app.use(createErrorHandler());
  return { app, metrics };
}
const scrape = (app: express.Express) =>
  request(app).get('/metrics').set('Authorization', `Bearer ${token}`);

it('authenticates scrapes before collecting database metrics', async () => {
  let reads = 0;
  const { app } = fixture(async () => {
    reads++;
    return { pending: 3, published: 4, dead: 1 };
  });
  await request(app).get('/metrics').expect(403);
  await request(app).get('/metrics').set('Authorization', 'Bearer wrong').expect(403);
  expect(reads).toBe(0);
  const result = await scrape(app).expect(200);
  expect(reads).toBe(1);
  expect(result.headers['content-type']).toMatch(/text\/plain/);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.text).not.toContain(token);
});

it('uses declared routes, isolates registries and excludes health checks and scrapes', async () => {
  const first = fixture();
  const second = fixture();
  await request(first.app).get('/items/private-user-id?email=private@example.test').expect(200);
  await request(first.app).get('/unknown-private-path').expect(404);
  await request(first.app).get('/health').expect(200);
  await scrape(first.app).expect(200);
  const body = (await scrape(first.app)).text;
  expect(body).toContain('route="/items/:id"');
  expect(body).toContain('route="_unmatched"');
  for (const secret of ['private-user-id', 'private@example.test', 'unknown-private-path'])
    expect(body).not.toContain(secret);
  const counter = (await first.metrics.registry.getMetricsAsJSON()).find(
    (row) => row.name === 'nutriplan_http_requests_total',
  )!;
  expect(counter.values.reduce((sum, row) => sum + row.value, 0)).toBe(2);
  expect((await scrape(second.app)).text).not.toContain('route="/items/:id"');
});

it('exports unavailable outbox data as NaN with failure status in the same scrape and recovers', async () => {
  let unavailable = false;
  const { app } = fixture(async () => {
    if (unavailable) throw new Error('Database unavailable');
    return { pending: 3, published: 4, dead: 1 };
  });
  const healthy = (await scrape(app)).text;
  expect(healthy).toMatch(/nutriplan_outbox_collection_success\{[^}]+\} 1/);
  expect(healthy).toMatch(/nutriplan_outbox_events\{[^\n]*state="PENDING"[^\n]* 3/);
  unavailable = true;
  const failed = (await scrape(app)).text;
  expect(failed).toMatch(/nutriplan_outbox_collection_success\{[^}]+\} 0/);
  expect(failed).toMatch(/nutriplan_outbox_events\{[^\n]*state="PENDING"[^\n]* Na[nN]/);
  unavailable = false;
  expect((await scrape(app)).text).toMatch(/nutriplan_outbox_collection_success\{[^}]+\} 1/);
});

it('records parser errors because instrumentation runs before the body parser', async () => {
  const { app } = fixture();
  await request(app).post('/items').set('Content-Type', 'application/json').send('{').expect(400);
  expect((await scrape(app)).text).toMatch(/nutriplan_http_errors_total\{[^\n]*status="400"/);
});

it('converts solver wall time to seconds and bounds labels', async () => {
  const { app, metrics } = fixture();
  metrics.observeSolver('MILP', 'FEASIBLE', 'SAMPLED_DAY_MENUS_V1', 500);
  metrics.observeSolver('untrusted-label', 'invalid', 'private-id', 250);
  metrics.observeSolver('MILP', 'FEASIBLE', 'ASSIGNMENT', NaN);
  const body = (await scrape(app)).text;
  expect(body).toMatch(
    /nutriplan_solver_duration_seconds_sum\{[^\n]*SAMPLED_DAY_MENUS_V1[^\n]* 0\.5/,
  );
  expect(body).toContain('algorithm="OTHER"');
  expect(body).not.toContain('private-id');
  expect(body).not.toContain('untrusted-label');
});
