import { issueAccessToken } from '@nutriplan/common';
import { jest } from '@jest/globals';
import { authenticate, requireOwnership, requireRole } from '../src/middleware/auth.ts';
import { requestIdMiddleware } from '../src/middleware/request-id.ts';

const secret = 'test-secret-that-is-long-enough-for-hmac';

function responseMock() {
  return {
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
  };
}

describe('authentication and authorization middleware', () => {
  it('verifies a signed access token and attaches the user', () => {
    const req = {
      get: () => `Bearer ${issueAccessToken({ id: 'user-1', role: 'CLIENT' }, secret)}`,
    };
    const next = jest.fn();
    authenticate({ secret })(req, {}, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({ id: 'user-1', role: 'CLIENT' });
  });

  it('rejects missing and invalid tokens', () => {
    const next = jest.fn();
    authenticate({ secret })({ get: () => undefined }, {}, next);
    expect(next.mock.calls[0][0].code).toBe('UNAUTHORIZED');

    const invalidNext = jest.fn();
    authenticate({ secret })({ get: () => 'Bearer invalid' }, {}, invalidNext);
    expect(invalidNext.mock.calls[0][0].code).toBe('UNAUTHORIZED');
  });

  it('enforces roles and resource ownership', async () => {
    const forbiddenNext = jest.fn();
    requireRole('ADMIN')({ user: { id: 'user-1', role: 'CLIENT' } }, {}, forbiddenNext);
    expect(forbiddenNext.mock.calls[0][0].statusCode).toBe(403);

    const ownershipNext = jest.fn();
    await requireOwnership(async () => 'someone-else')(
      { user: { id: 'user-1', role: 'CLIENT' } },
      {},
      ownershipNext,
    );
    expect(ownershipNext.mock.calls[0][0].statusCode).toBe(403);

    const adminNext = jest.fn();
    await requireOwnership(async () => 'someone-else')(
      { user: { id: 'admin-1', role: 'ADMIN' } },
      {},
      adminNext,
    );
    expect(adminNext).toHaveBeenCalledWith();
  });
});

describe('request correlation id', () => {
  it('propagates a safe id and replaces an unsafe value', () => {
    const requestId = '4ddc331f-8da4-4c60-bca9-78102ac403a2';
    const req = { get: () => requestId };
    const res = responseMock();
    requestIdMiddleware(req, res, () => {});
    expect(req.correlationId).toBe(requestId);
    expect(res.headers['X-Correlation-Id']).toBe(requestId);

    const unsafeReq = { get: () => 'bad id\nforged-header' };
    requestIdMiddleware(unsafeReq, responseMock(), () => {});
    expect(unsafeReq.correlationId).not.toContain('\n');
  });
});
