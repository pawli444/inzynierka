import { parseLoadTestProfile, validateLoadTestConfig } from '../src/config/load-test.ts';

it('keeps normal limits by default, including production', () => {
  expect(parseLoadTestProfile({ NODE_ENV: 'production' })).toBe('standard');
  expect(parseLoadTestProfile({ RATE_LIMIT_PROFILE: 'standard' })).toBe('standard');
});
it('allows load limits only with the test environment and isolated project ID', () => {
  expect(
    parseLoadTestProfile({
      NODE_ENV: 'test',
      RATE_LIMIT_PROFILE: 'load',
      NUTRIPLAN_LOAD_TEST_ID: 'nutriplan-load-12401240',
    }),
  ).toBe('load');
});
it.each(['production', 'development', undefined])(
  'rejects elevated limits with NODE_ENV=%s',
  (nodeEnv) => {
    expect(() =>
      parseLoadTestProfile({
        NODE_ENV: nodeEnv,
        RATE_LIMIT_PROFILE: 'load',
        NUTRIPLAN_LOAD_TEST_ID: 'nutriplan-load-12401240',
      }),
    ).toThrow('NODE_ENV=test');
  },
);
it.each([undefined, '', 'nutriplan', 'nutriplan-load-../bad'])(
  'rejects invalid isolation marker %s',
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
it('rejects unknown profiles and an application factory configuration bypass', () => {
  expect(() => parseLoadTestProfile({ RATE_LIMIT_PROFILE: 'disabled' })).toThrow('Invalid');
  expect(() =>
    validateLoadTestConfig({
      nodeEnv: 'production',
      rateLimitProfile: 'load',
      loadTestId: 'nutriplan-load-12401240',
    }),
  ).toThrow('NODE_ENV=test');
});
