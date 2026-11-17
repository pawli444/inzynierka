import { afterEach, afterAll } from '@jest/globals';
import nock from 'nock';
import { blockExternalSockets } from './network.ts';

// Raw malformed-request tests must reach the real HTTP parser unchanged.
// Activate Nock only in provider tests; the socket guard covers every suite.
nock.restore();
const restoreSockets = blockExternalSockets(() => nock.isActive());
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
  restoreSockets();
});
