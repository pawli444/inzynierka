import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventoryHttpRoutes, type ResourceRoute } from './audit-access-routes.ts';

const methods = ['get', 'post', 'patch', 'put', 'delete', 'head', 'options', 'trace'];
export function publicApiRoutes(routes: ResourceRoute[]) {
  return routes
    .filter(
      (route) =>
        route.path.startsWith('/api/v1/') &&
        !(
          route.method === 'POST' &&
          route.path === '/api/v1/payments/mock/complete/:sessionId' &&
          route.file === 'services/payments-service/src/app.ts'
        ),
    )
    .map((route) => ({
      ...route,
      path: route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
    }));
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** Checks route coverage only; it does not validate request/response schemas or authorize scans. */
export function checkOpenApiCoverage(spec: unknown, routes: ResourceRoute[]) {
  if (
    !object(spec) ||
    typeof spec.openapi !== 'string' ||
    !/^3\.(0|1)\./.test(spec.openapi) ||
    !object(spec.paths)
  )
    throw new Error('Expected an OpenAPI 3.0/3.1 JSON document with paths');
  const documented = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) {
    if (path.startsWith('x-')) continue;
    if (!path.startsWith('/') || !object(item) || '$ref' in item)
      throw new Error('Invalid path item; resolve references before checking coverage');
    for (const method of methods)
      if (method in item) {
        if (
          !object(item[method]) ||
          !object(item[method].responses) ||
          !Object.keys(item[method].responses).length
        )
          throw new Error('Every documented operation needs responses');
        documented.add(`${method.toUpperCase()} ${path}`);
      }
  }
  const expected = new Set(publicApiRoutes(routes).map((route) => `${route.method} ${route.path}`));
  return {
    total: expected.size,
    documented: [...expected].filter((key) => documented.has(key)).length,
    missing: [...expected].filter((key) => !documented.has(key)).sort(),
    extra: [...documented].filter((key) => !expected.has(key)).sort(),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const routes = await inventoryHttpRoutes();
    if (args.length === 1 && args[0] === '--inventory') {
      console.log(JSON.stringify(publicApiRoutes(routes), null, 2));
    } else {
      if (args.length !== 1)
        throw new Error('Usage: npm run audit:openapi -- <spec.json> (or --inventory)');
      const report = checkOpenApiCoverage(JSON.parse(await readFile(args[0], 'utf8')), routes);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.missing.length || report.extra.length ? 1 : 0;
    }
  } catch {
    console.error(
      'OpenAPI coverage check failed: provide a readable OpenAPI 3.0/3.1 JSON file with resolved path items and operation responses. No scan was started.',
    );
    process.exitCode = 2;
  }
}
