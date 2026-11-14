import { alertCounts, localTarget, readOnlyPaths } from '../../../../scripts/zap-baseline.ts';

it.each([
  'https://example.com',
  'http://example.com',
  'http://127.0.0.1.evil.test',
  'http://user:password@localhost:8080',
  'http://localhost:8080/api/v1',
  'http://localhost:8080/?token=secret',
  'http://localhost:8080/#secret',
])('refuses a nonlocal or ambiguous scanner target: %s', (target) => {
  expect(() => localTarget(target)).toThrow();
});
it('accepts loopback origins without letting a target path expand the scan scope', () => {
  expect(localTarget('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  expect(localTarget('http://[::1]:8080/')).toBe('http://[::1]:8080');
  expect(localTarget('http://localhost:8080')).toBe('http://localhost:8080');
});
it.each([
  '/api/v1/auth/logout',
  '/api/v1/auth/refresh',
  '/internal/users',
  '/api/v1/internal/users',
  '//external.test/path',
  '/api/v1/users/../../auth/logout',
  '/api/v1/users/me?token=secret',
])('excludes unsafe discovery paths: %s', (path) => {
  expect(() => readOnlyPaths([path])).toThrow();
});
it('fails the report gate on High independently of the scanner warning exit status', () => {
  expect(
    alertCounts({ site: [{ alerts: [{ riskcode: '3' }, { riskcode: '2' }, { riskcode: '2' }] }] }),
  ).toEqual({ informational: 0, low: 0, medium: 2, high: 1 });
});
it.each([{}, { site: [] }, { site: [{ alerts: [{ riskcode: 'unknown' }] }] }])(
  'refuses malformed or missing scan evidence',
  (report) => {
    expect(() => alertCounts(report)).toThrow();
  },
);
