import {
  assertLocalImportReferences,
  importCoverage,
} from '../../../../scripts/zap-openapi-smoke.ts';
it('counts methods separately, resolves concrete resource paths and reports missing operations', () => {
  expect(
    importCoverage(
      ['GET /api/v1/orders/{id}', 'POST /api/v1/orders', 'PATCH /api/v1/orders/{id}'],
      [
        { method: 'GET', path: '/api/v1/orders/abc' },
        { method: 'GET', path: '/api/v1/orders/abc' },
        { method: 'POST', path: '/api/v1/orders' },
      ],
    ),
  ).toEqual({
    imported: ['GET /api/v1/orders/{id}', 'POST /api/v1/orders'],
    missing: ['PATCH /api/v1/orders/{id}'],
    excludedReceived: false,
  });
});
it('does not confuse nested paths or regex metacharacters with valid templates', () => {
  const result = importCoverage(
    ['GET /api/v1/orders/{id}', 'GET /api/v1/x+y'],
    [
      { method: 'GET', path: '/api/v1/orders/a/history' },
      { method: 'GET', path: '/api/v1/xy' },
    ],
  );
  expect(result.imported).toEqual([]);
  expect(result.missing).toHaveLength(2);
});
it('fails evidence if the excluded logout request was actually sent', () => {
  expect(
    importCoverage([], [{ method: 'POST', path: '/api/v1/auth/logout' }]).excludedReceived,
  ).toBe(true);
});
it.each(['https://external.test/schema.json', 'file:///etc/passwd', '../other.json#/Schema'])(
  'rejects external references before importing: %s',
  (ref) => {
    expect(() => assertLocalImportReferences({ nested: [{ $ref: ref }] })).toThrow();
  },
);
it('allows internal schema references without fetching external data', () => {
  expect(() =>
    assertLocalImportReferences({ content: { $ref: '#/components/schemas/Error' } }),
  ).not.toThrow();
});
