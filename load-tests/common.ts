import http, { type Response } from 'k6/http';
import { check, sleep } from 'k6';
import crypto from 'k6/crypto';
import execution from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Counter, Trend, Rate } from 'k6/metrics';
import type { Options } from 'k6/options';
import type { LoadFixture, LoadUser } from './types.ts';

const users = new SharedArray<LoadUser>(
  'users',
  () => (JSON.parse(open('/fixture/users.json')) as LoadFixture).users,
);
const weekStart = __ENV.WEEK_START;
if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart))
  throw new Error('Missing fixture WEEK_START');
const base = 'https://localhost:8443/api/v1';
const failures = new Counter('business_failures');
const planSamples = new Counter('plan_samples');
const algorithms = Object.fromEntries(
  ['MILP', 'GENETIC', 'GREEDY'].map((name) => [name, new Counter(`plans_${name}`)]),
);
const responses = Object.fromEntries(
  [0, 400, 401, 409, 422, 429, 500, 502, 503, 504].map((status) => [
    status,
    new Counter(`responses_${status}`),
  ]),
);
const phases = Object.fromEntries(
  ['steady_100', 'ramp_200', 'ramp_500', 'steady_500', 'steady_1000'].map((name) => [
    name,
    {
      latency: new Trend(`stage_${name}_http_ms`, true),
      failures: new Rate(`stage_${name}_failures`),
    },
  ]),
);
function measuredPhase() {
  const elapsed = execution.instance.currentTestRunDuration;
  if (__ENV.WORKLOAD_PROFILE === 'load' && elapsed >= 120000 && elapsed < 720000)
    return 'steady_100';
  if (__ENV.WORKLOAD_PROFILE === 'stress') {
    if (elapsed >= 120000 && elapsed < 180000) return 'ramp_200';
    if (elapsed >= 180000 && elapsed < 240000) return 'ramp_500';
    if (elapsed >= 240000 && elapsed < 360000) return 'steady_500';
  }
  if (__ENV.WORKLOAD_PROFILE === 'spike' && elapsed >= 60000 && elapsed < 90000)
    return 'steady_1000';
  return undefined;
}
const quality = Object.fromEntries(
  [
    'objectiveValue',
    'calorieDeviationPct',
    'macroDeviationPct',
    'diversityScore',
    'solveTimeMs',
    'totalCostPln',
  ].map((name) => [name, new Trend(`plan_${name}`, name === 'solveTimeMs')]),
);
const latency: Record<string, Trend> = Object.fromEntries(
  [
    'login',
    'meals',
    'me',
    'profile_read',
    'profile_write',
    'address_create',
    'address_delete',
    'orders_read',
    'generate',
    'plan_accept',
    'order_create',
  ].map((name) => [name, new Trend(`endpoint_${name}_ms`, true)]),
);

export const baseOptions: Options = {
  insecureSkipTLSVerify: true,
  discardResponseBodies: true,
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response', 'check', 'error_code'],
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    business_failures: ['count==0'],
  },
};
export const crudThresholds = { 'http_req_duration{workload:crud}': ['p(95)<500', 'p(99)<1000'] };
export const generationThresholds = { 'http_req_duration{workload:generatePlan}': ['p(95)<3000'] };

function uuid() {
  const bytes = new Uint8Array(crypto.randomBytes(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function user() {
  return { ...users[(__VU - 1) % users.length] };
}
function call(
  method: string,
  path: string,
  endpoint: string,
  workload: string,
  account: LoadUser,
  expected: number,
  body?: unknown,
  responseBody = false,
  extraHeaders = {},
) {
  const phase = measuredPhase();
  const response = http.request(
    method,
    base + path,
    body === undefined ? null : JSON.stringify(body),
    {
      headers: {
        Authorization: `Bearer ${account.token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': uuid(),
        ...extraHeaders,
      },
      tags: { endpoint, workload, name: `${method} ${endpoint}`, ...(phase ? { phase } : {}) },
      timeout: '12s',
      responseType: responseBody ? 'text' : 'none',
    },
  );
  latency[endpoint].add(response.timings.duration);
  const ok = check(response, {
    [`${endpoint}: expected HTTP ${expected}`]: (r) => r.status === expected,
  });
  failures.add(ok ? 0 : 1);
  responses[response.status]?.add(1);
  if (phase) {
    phases[phase].latency.add(response.timings.duration);
    phases[phase].failures.add(!ok);
  }
  return ok ? response : null;
}
function data(response: Response | null) {
  return response?.json('data') as Record<string, unknown> | undefined;
}
function plan(account: LoadUser) {
  const generated = data(
    call(
      'POST',
      '/meal-plans/generate',
      'generate',
      'generatePlan',
      account,
      201,
      { weekStart },
      true,
    ),
  );
  if (!generated) return null;
  planSamples.add(1);
  algorithms[String(generated.algorithm)]?.add(1);
  for (const [name, metric] of Object.entries(quality)) {
    const value = Number(generated[name]);
    if (generated[name] !== null && generated[name] !== undefined && Number.isFinite(value))
      metric.add(value);
  }
  const days = generated.days as { items: unknown[] }[];
  const valid = check(generated, {
    'plan: complete finite quality metrics': () =>
      Object.keys(quality).every(
        (name) =>
          generated[name] !== null &&
          generated[name] !== undefined &&
          Number.isFinite(Number(generated[name])),
      ),
    'plan: feasible seven days of five meals': () =>
      generated.feasible === true &&
      days.length === 7 &&
      days.every((day) => day.items.length === 5),
  });
  failures.add(valid ? 0 : 1);
  return valid ? String(generated.id) : null;
}

export function crud() {
  const account = user();
  call('GET', '/meals?page=1&limit=20', 'meals', 'crud', account, 200);
  call('GET', '/users/me', 'me', 'crud', account, 200);
  call('GET', '/users/me/profile', 'profile_read', 'crud', account, 200);
  call('PATCH', '/users/me/profile', 'profile_write', 'crud', account, 200, {
    weeklyBudgetPln: 90000,
  });
  const address = data(
    call(
      'POST',
      '/users/me/addresses',
      'address_create',
      'crud',
      account,
      201,
      { street: 'Testowa 2', city: 'Warszawa', postalCode: '00-001' },
      true,
    ),
  );
  if (address)
    call('DELETE', `/users/me/addresses/${address.id}`, 'address_delete', 'crud', account, 204);
  call('GET', '/orders', 'orders_read', 'crud', account, 200);
  sleep(1);
}

export function generate() {
  plan(user());
  sleep(1);
}

export function journey() {
  const account = user();
  const session = data(
    call(
      'POST',
      '/auth/login',
      'login',
      'auth',
      account,
      200,
      { email: account.email, password: account.password },
      true,
    ),
  );
  if (!session) {
    sleep(1);
    return;
  }
  account.token = String(session.accessToken);
  call('GET', '/meals?page=1&limit=20', 'meals', 'crud', account, 200);
  const id = plan(account);
  if (!id || !call('PATCH', `/meal-plans/${id}/accept`, 'plan_accept', 'crud', account, 200, {})) {
    sleep(1);
    return;
  }
  const order = data(
    call(
      'POST',
      '/orders',
      'order_create',
      'crud',
      account,
      201,
      { mealPlanId: id, addressId: account.addressId },
      true,
      { 'Idempotency-Key': uuid() },
    ),
  );
  if (order) {
    const ok = check(order, {
      'order: pending payment and server price': () =>
        order.status === 'PENDING_PAYMENT' && Number(order.totalPln) > 0,
    });
    failures.add(ok ? 0 : 1);
  }
  sleep(1);
}

export function handleSummary(result: unknown) {
  return { '/results/summary.json': JSON.stringify(result, null, 2) };
}
