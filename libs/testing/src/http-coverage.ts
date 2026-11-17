import supertest from 'supertest';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';

export interface ApiRoute {
  method: string;
  path: string;
  file: string;
  line: number;
}
export interface ApiWitness {
  method: string;
  path: string;
  status: number;
  file: string;
  test: string;
  errorFormatValid: boolean;
}
interface Layer {
  route?: { path: unknown; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}
function registeredOperations(app: unknown): Set<string> {
  const operations = new Set<string>();
  const inspect = (listener: unknown) => {
    const root = listener as { _router?: { stack?: Layer[] } };
    function walk(stack: Layer[]) {
      for (const layer of stack) {
        if (typeof layer.route?.path === 'string')
          for (const method of Object.keys(layer.route.methods))
            operations.add(
              `${method.toUpperCase()} ${layer.route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`,
            );
        if (layer.handle?.stack) walk(layer.handle.stack);
      }
    }
    walk(root?._router?.stack ?? []);
  };
  if (typeof app === 'function') inspect(app);
  else if (app && typeof (app as { listeners?: unknown }).listeners === 'function')
    for (const listener of (app as { listeners(event: string): unknown[] }).listeners('request'))
      inspect(listener);
  return operations;
}
export function matchApiRoute(routes: ApiRoute[], method: string, path: string) {
  // Static dictionaries must not be counted as successful /{id} lookups.
  return [...routes]
    .sort((a, b) => (a.path.match(/\{/g)?.length ?? 0) - (b.path.match(/\{/g)?.length ?? 0))
    .find(
      (route) =>
        route.method === method.toUpperCase() &&
        new RegExp(
          '^' +
            route.path
              .split('/')
              .map((part) =>
                /^\{[^}]+\}$/.test(part) ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
              )
              .join('/') +
            '/?$',
        ).test(path),
    );
}
export function validApiError(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('error' in body)) return false;
  const error = body.error;
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.length &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.length &&
    'correlationId' in error &&
    (error.correlationId === null || typeof error.correlationId === 'string'),
  );
}
export function summarizeApiCoverage(routes: ApiRoute[], witnesses: ApiWitness[]) {
  const operations = routes.map((route) => {
    const seen = witnesses.filter((w) => w.method === route.method && w.path === route.path);
    return {
      ...route,
      positive: seen.filter((w) => w.status >= 200 && w.status < 300),
      negative: seen.filter((w) => w.status >= 400 && w.status < 500),
    };
  });
  const missingPositive = operations
    .filter((op) => !op.positive.length)
    .map((op) => `${op.method} ${op.path}`);
  const missingNegative = operations
    .filter((op) => !op.negative.length)
    .map((op) => `${op.method} ${op.path}`);
  const malformedErrors = witnesses.filter(
    (w) => w.status >= 400 && w.status < 500 && !w.errorFormatValid,
  );
  const requiredStatuses = [400, 401, 403, 404, 409, 422, 429];
  const missingStatuses = requiredStatuses.filter(
    (status) => !witnesses.some((w) => w.status === status),
  );
  return {
    total: operations.length,
    complete: operations.filter((op) => op.positive.length && op.negative.length).length,
    missingPositive,
    missingNegative,
    malformedErrors,
    missingStatuses,
    operations,
    passed:
      operations.length > 0 &&
      !missingPositive.length &&
      !missingNegative.length &&
      !malformedErrors.length &&
      !missingStatuses.length,
  };
}
export function observeApiRequests(
  directory: string,
  testFile: string,
  currentTest: () => string | undefined,
) {
  const routes = JSON.parse(
    readFileSync(join(directory, '..', 'api-inventory.json'), 'utf8'),
  ) as ApiRoute[];
  const seen = new Map<string, ApiWitness>();
  const original = supertest.Test.prototype.end;
  supertest.Test.prototype.end = function (callback) {
    const route = matchApiRoute(routes, this.method, new URL(this.url).pathname);
    const test = currentTest();
    // A gateway only registers proxy middleware. Its fake upstream replies cannot
    // certify the actual resource's route; require the route on this Express app.
    if (route && test && registeredOperations(this.app).has(`${route.method} ${route.path}`))
      this.once('response', (response: supertest.Response) => {
        const witness = {
          method: route.method,
          path: route.path,
          status: response.status,
          file: relative(process.cwd(), testFile),
          test,
          errorFormatValid: validApiError(response.body),
        };
        const key = `${route.method} ${route.path} ${response.status}`;
        // Keep malformed responses even if a valid response with the same status existed.
        if (!seen.has(key) || !witness.errorFormatValid) seen.set(key, witness);
      });
    return original.call(this, callback);
  };
  return () => {
    supertest.Test.prototype.end = original;
    const name = createHash('sha256').update(testFile).digest('hex');
    writeFileSync(join(directory, `${name}.json`), JSON.stringify([...seen.values()]) + '\n');
  };
}
