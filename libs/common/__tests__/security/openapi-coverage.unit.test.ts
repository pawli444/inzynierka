import { checkOpenApiCoverage, publicApiRoutes } from '../../../../scripts/audit-openapi.ts';
const routes = [
  { method: 'GET', path: '/api/v1/orders/:id', file: 'orders.ts', line: 1 },
  { method: 'POST', path: '/api/v1/orders', file: 'orders.ts', line: 2 },
  { method: 'GET', path: '/internal/users/:id', file: 'users.ts', line: 3 },
  { method: 'GET', path: '/health', file: 'users.ts', line: 4 },
];
const operation = { responses: { '200': { description: 'OK' } } };
it('detects missing writes and stale documented routes despite a documented resource GET', () => {
  const report = checkOpenApiCoverage(
    {
      openapi: '3.0.3',
      paths: {
        '/api/v1/orders/{id}': { get: operation },
        '/api/v1/old': { post: operation },
      },
    },
    routes,
  );
  expect(report).toEqual({
    total: 2,
    documented: 1,
    missing: ['POST /api/v1/orders'],
    extra: ['POST /api/v1/old'],
  });
});
it('accepts complete public coverage without demanding internal endpoints or health checks', () => {
  expect(
    checkOpenApiCoverage(
      {
        openapi: '3.1.0',
        paths: {
          '/api/v1/orders/{id}': { parameters: [{ name: 'id', in: 'path' }], get: operation },
          '/api/v1/orders': { post: operation },
        },
      },
      routes,
    ),
  ).toEqual({ total: 2, documented: 2, missing: [], extra: [] });
  expect(publicApiRoutes(routes)).toHaveLength(2);
});
it.each([
  {},
  { openapi: '2.0', paths: {} },
  { openapi: '3.0.3', paths: [] },
  { openapi: '3.0.3', paths: { '/api/v1/orders': { $ref: 'https://external.test/spec.json' } } },
  { openapi: '3.0.3', paths: { '/api/v1/orders': { post: {} } } },
])('fails closed on malformed or unresolved documents', (spec) => {
  expect(() => checkOpenApiCoverage(spec, routes)).toThrow();
});
