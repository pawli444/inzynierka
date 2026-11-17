import { parseLoadTestProfile, validateLoadTestConfig } from '../src/config/load-test.ts';

it('keeps generation limits in standard and production configurations', () => {
  expect(parseLoadTestProfile({ NODE_ENV: 'production' })).toBe('standard');
  expect(parseLoadTestProfile({ RATE_LIMIT_PROFILE: 'standard' })).toBe('standard');
});
it('accepts a named isolated test run', () => {
  expect(
    validateLoadTestConfig({
      nodeEnv: 'test',
      rateLimitProfile: 'load',
      loadTestId: 'nutriplan-load-12401240',
    }),
  ).toBe('load');
});
it.each(['production', 'development', undefined])('rejects NODE_ENV=%s', (nodeEnv) => {
  expect(() =>
    parseLoadTestProfile({
      NODE_ENV: nodeEnv,
      RATE_LIMIT_PROFILE: 'load',
      NUTRIPLAN_LOAD_TEST_ID: 'nutriplan-load-12401240',
    }),
  ).toThrow('NODE_ENV=test');
});
it.each([undefined, '', 'nutriplan', 'nutriplan-load-../bad'])(
  'rejects invalid run ID %s',
  (id) => {
    expect(() =>
      parseLoadTestProfile({
        NODE_ENV: 'test',
        RATE_LIMIT_PROFILE: 'load',
        NUTRIPLAN_LOAD_TEST_ID: id,
      }),
    ).toThrow('isolated');
  },
);
it('rejects unknown profiles', () => {
  expect(() => parseLoadTestProfile({ RATE_LIMIT_PROFILE: 'disabled' })).toThrow('Invalid');
});
