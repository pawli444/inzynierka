import { matchApiRoute, validApiError, summarizeApiCoverage } from '../src/http-coverage.ts';
import { observeApiRequests } from '../src/http-coverage.ts';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import request from 'supertest';
import express from 'express';
const routes = [
  { method: 'GET', path: '/api/v1/meals/{id}', file: 'service.ts', line: 1 },
  { method: 'GET', path: '/api/v1/meals/categories', file: 'service.ts', line: 2 },
];
it('matches static routes before ID routes and keeps methods distinct', () => {
  expect(matchApiRoute(routes, 'GET', '/api/v1/meals/categories')?.path).toBe(
    '/api/v1/meals/categories',
  );
  expect(matchApiRoute(routes, 'GET', '/api/v1/meals/invalid')?.path).toBe('/api/v1/meals/{id}');
  expect(matchApiRoute(routes, 'POST', '/api/v1/meals/categories')).toBeUndefined();
});
it('requires code, message and correlationId in an actual API error', () => {
  expect(
    validApiError({ error: { code: 'INVALID', message: 'Bad input', correlationId: null } }),
  ).toBe(true);
  for (const body of [
    {},
    null,
    { error: { code: 'INVALID', message: 'Bad input' } },
    { error: { code: 1, message: 'Bad', correlationId: null } },
  ])
    expect(validApiError(body)).toBe(false);
});
it('does not certify unexecuted routes or use 5xx as negative client scenarios', () => {
  const witness = {
    method: 'GET',
    path: routes[0].path,
    status: 500,
    file: 'example.integration.test.ts',
    test: 'dependency outage',
    errorFormatValid: true,
  };
  const report = summarizeApiCoverage(routes, [witness]);
  expect(report).toMatchObject({ passed: false, complete: 0 });
  expect(report.missingPositive).toHaveLength(2);
  expect(report.missingNegative).toHaveLength(2);
  expect(report.missingStatuses).toContain(422);
});
it('ignores middleware-only proxy replies and saves no response bodies or authorization headers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'http-witness-'));
  const directory = join(root, 'api');
  mkdirSync(directory);
  writeFileSync(join(root, 'api-inventory.json'), JSON.stringify(routes));
  const finish = observeApiRequests(
    directory,
    join(process.cwd(), 'witness.integration.test.ts'),
    () => 'real HTTP witness',
  );
  try {
    const proxy = express();
    proxy.use('/api/v1', (_req, res) => res.json({ forwarded: true }));
    await request(proxy).get('/api/v1/meals/categories').expect(200);
    const resource = express();
    resource.get('/api/v1/meals/categories', (_req, res) =>
      res.json({ privateValue: 'must-not-be-recorded' }),
    );
    await request(resource)
      .get('/api/v1/meals/categories')
      .set('Authorization', 'Bearer must-not-be-recorded')
      .expect(200);
  } finally {
    finish();
  }
  try {
    const raw = readFileSync(join(directory, readdirSync(directory)[0]), 'utf8');
    const witnesses = JSON.parse(raw);
    expect(witnesses).toHaveLength(1);
    expect(witnesses[0]).toMatchObject({
      method: 'GET',
      path: '/api/v1/meals/categories',
      status: 200,
    });
    expect(raw).not.toContain('must-not-be-recorded');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
