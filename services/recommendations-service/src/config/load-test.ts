/** Independent service guard: production must reject test limit overrides. */
export function parseLoadTestProfile(env: NodeJS.ProcessEnv) {
  const profile = env.RATE_LIMIT_PROFILE ?? 'standard';
  if (profile === 'standard') return 'standard';
  if (profile !== 'load') throw new Error('Invalid RATE_LIMIT_PROFILE');
  if (
    env.NODE_ENV !== 'test' ||
    !/^nutriplan-load-[a-f0-9]{8}$/.test(env.NUTRIPLAN_LOAD_TEST_ID ?? '')
  )
    throw new Error('Load limits require NODE_ENV=test and an isolated load-test ID');
  return 'load';
}
export function validateLoadTestConfig(config: {
  nodeEnv?: string;
  rateLimitProfile?: string;
  loadTestId?: string;
}) {
  return parseLoadTestProfile({
    NODE_ENV: config.nodeEnv,
    RATE_LIMIT_PROFILE: config.rateLimitProfile,
    NUTRIPLAN_LOAD_TEST_ID: config.loadTestId,
  });
}
