import { afterEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { AuthSession } from './auth-session';

const user = {
  id: 'b9c8b471-869b-4b8f-9a63-6ac9a27c5327',
  firstName: 'Jan',
  lastName: 'Testowy',
  email: 'jan@example.test',
  role: 'CLIENT',
  emailVerified: false,
};
const sessions: AuthSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

function respond(config: InternalAxiosRequestConfig, data: unknown, status = 200) {
  const response = { config, data, status, statusText: String(status), headers: {} };
  if (status >= 400)
    throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, response);
  return response;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setup(
  handler: (config: InternalAxiosRequestConfig) => Promise<ReturnType<typeof respond>>,
  csrf: () => string | undefined = () => 'signed-csrf',
) {
  const http = axios.create({ adapter: handler });
  const auth = axios.create({ adapter: handler, withCredentials: true });
  const session = new AuthSession(http, auth, csrf);
  sessions.push(session);
  return { session, http };
}
const credentials = { email: user.email, password: 'DlugieHasloTestowe' };

describe('tab-local authentication', () => {
  it('deduplicates bootstrap, uses CSRF and fetches /users/me after refresh', async () => {
    const calls: string[] = [];
    const { session } = setup(async (config) => {
      calls.push(config.url!);
      if (config.url === '/auth/refresh') {
        expect(config.headers.get('X-CSRF-Token')).toBe('signed-csrf');
        return respond(config, { data: { accessToken: 'fresh' } });
      }
      expect(config.headers.get('Authorization')).toBe('Bearer fresh');
      return respond(config, { data: { user } });
    });
    await Promise.all([session.restore(), session.restore(), session.restore()]);
    expect(calls).toEqual(['/auth/refresh', '/users/me']);
    expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user });
  });

  it('does not attempt refresh without a CSRF cookie and never writes tokens to Web Storage', async () => {
    const storage = vi.spyOn(window.Storage.prototype, 'setItem');
    const handler = vi.fn(async (config: InternalAxiosRequestConfig) =>
      respond(config, { data: { user, accessToken: 'private-token' } }),
    );
    const { session } = setup(handler, () => undefined);
    await session.restore();
    expect(handler).not.toHaveBeenCalled();
    await session.login(credentials);
    expect(session.getSnapshot().status).toBe('authenticated');
    expect(storage).not.toHaveBeenCalled();
  });

  it('queues parallel expired requests behind exactly one refresh', async () => {
    const gate = deferred();
    let refreshes = 0;
    const { session, http } = setup(async (config) => {
      if (config.url === '/auth/login')
        return respond(config, { data: { accessToken: 'old', user } });
      if (config.url === '/auth/refresh') {
        refreshes++;
        await gate.promise;
        return respond(config, { data: { accessToken: 'new' } });
      }
      return respond(
        config,
        { ok: true },
        config.headers.get('Authorization') === 'Bearer new' ? 200 : 401,
      );
    });
    await session.login(credentials);
    const requests = Promise.all([http.get('/one'), http.get('/two')]);
    await vi.waitFor(() => expect(refreshes).toBe(1));
    gate.resolve();
    expect((await requests).map((r) => r.status)).toEqual([200, 200]);
    expect(refreshes).toBe(1);
  });

  it('keeps the signed-in session after an incorrect current password', async () => {
    const calls: (string | undefined)[] = [];
    const { session, http } = setup(async (config) => {
      calls.push(config.url);
      if (config.url === '/auth/login')
        return respond(config, { data: { accessToken: 'valid', user } });
      return respond(config, { error: { code: 'INVALID_CURRENT_PASSWORD' } }, 401);
    });
    await session.login(credentials);
    await expect(http.patch('/users/me/password', {})).rejects.toBeInstanceOf(AxiosError);
    expect(calls).toEqual(['/auth/login', '/users/me/password']);
    expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user });
  });

  it('reuses the new token for a delayed old-token 401 instead of refreshing twice', async () => {
    const late = deferred();
    let refreshes = 0;
    const { session, http } = setup(async (config) => {
      if (config.url === '/auth/login')
        return respond(config, { data: { accessToken: 'old', user } });
      if (config.url === '/auth/refresh') {
        refreshes++;
        return respond(config, { data: { accessToken: 'new' } });
      }
      if (config.url === '/late' && config.headers.get('Authorization') === 'Bearer old')
        await late.promise;
      return respond(config, {}, config.headers.get('Authorization') === 'Bearer new' ? 200 : 401);
    });
    await session.login(credentials);
    const first = http.get('/first');
    const second = http.get('/late');
    await first;
    late.resolve();
    await second;
    expect(refreshes).toBe(1);
  });

  it('rejects the full queue and clears state when refresh fails without a retry loop', async () => {
    const gate = deferred();
    let refreshes = 0;
    const { session, http } = setup(async (config) => {
      if (config.url === '/auth/login')
        return respond(config, { data: { accessToken: 'old', user } });
      if (config.url === '/auth/refresh') {
        refreshes++;
        await gate.promise;
      }
      return respond(config, {}, 401);
    });
    await session.login(credentials);
    const requests = Promise.allSettled([http.get('/one'), http.get('/two')]);
    await vi.waitFor(() => expect(refreshes).toBe(1));
    gate.resolve();
    expect((await requests).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(session.getSnapshot().status).toBe('anonymous');
    await expect(http.get('/three')).rejects.toBeInstanceOf(AxiosError);
    expect(refreshes).toBe(1);
  });

  it('limits the replay to one attempt even when the freshly issued access token is rejected', async () => {
    let refreshes = 0;
    const { session, http } = setup(async (config) => {
      if (config.url === '/auth/login')
        return respond(config, { data: { accessToken: 'old', user } });
      if (config.url === '/auth/refresh') {
        refreshes++;
        return respond(config, { data: { accessToken: 'still-bad' } });
      }
      return respond(config, {}, 401);
    });
    await session.login(credentials);
    await expect(http.get('/protected')).rejects.toBeInstanceOf(AxiosError);
    expect(refreshes).toBe(1);
    expect(session.getSnapshot().status).toBe('anonymous');
  });

  it('waits for cookie rotation on logout and never resurrects the session from a late response', async () => {
    const gate = deferred();
    let csrf = 'before-rotation';
    let refreshes = 0;
    const calls: string[] = [];
    const { session, http } = setup(
      async (config) => {
        calls.push(config.url!);
        if (config.url === '/auth/login')
          return respond(config, { data: { accessToken: 'old', user } });
        if (config.url === '/auth/refresh') {
          refreshes++;
          await gate.promise;
          csrf = 'after-rotation';
          return respond(config, { data: { accessToken: 'late' } });
        }
        if (config.url === '/auth/logout') {
          expect(config.headers.get('X-CSRF-Token')).toBe('after-rotation');
          return respond(config, undefined, 204);
        }
        return respond(config, {}, 401);
      },
      () => csrf,
    );
    await session.login(credentials);
    const request = Promise.allSettled([http.get('/protected')]);
    await vi.waitFor(() => expect(refreshes).toBe(1));
    const logout = session.logout();
    gate.resolve();
    await Promise.all([request, logout]);
    expect(calls.indexOf('/auth/logout')).toBeGreaterThan(calls.indexOf('/auth/refresh'));
    expect(session.getSnapshot()).toEqual({ status: 'anonymous', user: null });
    await expect(http.get('/after-logout')).rejects.toBeInstanceOf(AxiosError);
    expect(refreshes).toBe(1);
  });

  it('registration creates no authenticated session', async () => {
    const { session } = setup(
      async (config) => respond(config, { data: { user } }),
      () => undefined,
    );
    await session.restore();
    await session.register({ ...credentials, firstName: user.firstName, lastName: user.lastName });
    expect(session.getSnapshot().status).toBe('anonymous');
  });
});
