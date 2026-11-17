import { afterEach, afterAll, expect } from '@jest/globals';
import nock from 'nock';
import { blockExternalSockets } from './network.ts';

// Raw malformed-request tests must reach the real HTTP parser unchanged.
// Activate Nock only in provider tests; the socket guard covers every suite.
nock.restore();
const restoreSockets = blockExternalSockets(() => nock.isActive());
const testFile = expect.getState().testPath;
const finishHttpCoverage =
  process.env.NUTRIPLAN_HTTP_COVERAGE_DIR && testFile?.endsWith('.integration.test.ts')
    ? (await import('./http-coverage.ts')).observeApiRequests(
        process.env.NUTRIPLAN_HTTP_COVERAGE_DIR,
        testFile,
        () => expect.getState().currentTestName,
      )
    : undefined;
nock.disableNetConnect();
nock.enableNetConnect((host) => /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host));
afterEach(() => {
  const pending = nock.pendingMocks();
  nock.abortPendingRequests();
  nock.cleanAll();
  if (nock.isActive()) nock.restore();
  if (pending.length) throw new Error(`Unconsumed HTTP mock: ${pending.join(', ')}`);
});
afterAll(() => {
  finishHttpCoverage?.();
  restoreSockets();
});
