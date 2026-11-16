import { testDatabaseUrl } from '../../../../scripts/security/fixture.ts';
it.each([
  'postgresql://user:password@db.example.test/app_test',
  'postgresql://user:password@localhost/users',
  'postgresql://user:password@localhost/app_test?options=unsafe',
  'http://localhost/app_test',
])('refuses a fixture DB target that could escape local test isolation', (value) => {
  expect(() => testDatabaseUrl(value)).toThrow();
});
it('accepts an explicit local test database without reading DATABASE_URL', () => {
  expect(testDatabaseUrl('postgresql://test@localhost:5433/app_test').pathname).toBe('/app_test');
});
