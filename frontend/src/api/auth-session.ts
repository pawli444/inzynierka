import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { z } from 'zod';

const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  role: z.enum(['CLIENT', 'ADMIN', 'COURIER']),
  emailVerified: z.boolean(),
});
export type User = z.infer<typeof userSchema>;
export type AuthState = { status: 'loading' | 'anonymous' | 'authenticated'; user: User | null };
type AuthRequest = InternalAxiosRequestConfig & {
  _sessionVersion?: number;
  _tokenUsed?: string;
  _retried?: boolean;
};

export function readCsrfCookie() {
  const value = document.cookie
    .split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith('csrf_token='))
    ?.slice(11);
  try {
    return value ? decodeURIComponent(value) : undefined;
  } catch {
    return undefined;
  }
}

/** One instance per tab. Access tokens and user state exist only in this instance's memory. */
export class AuthSession {
  private token?: string;
  private version = 0;
  private state: AuthState = { status: 'loading', user: null };
  private listeners = new Set<() => void>();
  private refreshFlight?: Promise<string>;
  private bootstrapFlight?: Promise<void>;
  private logoutFlight?: Promise<void>;
  private requestInterceptor: number;
  private responseInterceptor: number;

  constructor(
    private http: AxiosInstance,
    private authHttp: AxiosInstance,
    private csrf = readCsrfCookie,
  ) {
    this.requestInterceptor = http.interceptors.request.use((config: AuthRequest) => {
      config._sessionVersion = this.version;
      config._tokenUsed = this.token;
      if (this.token) config.headers.set('Authorization', `Bearer ${this.token}`);
      else config.headers.delete('Authorization');
      return config;
    });
    this.responseInterceptor = http.interceptors.response.use(
      (r) => r,
      async (error: unknown) => {
        if (!axios.isAxiosError(error) || error.response?.status !== 401 || !error.config)
          throw error;
        if (error.response.data?.error?.code === 'INVALID_CURRENT_PASSWORD') throw error;
        const config = error.config as AuthRequest;
        if (config._sessionVersion !== this.version || !this.token) throw error;
        if (config._retried) {
          this.clear();
          throw error;
        }
        config._retried = true;
        const version = this.version;
        try {
          // A delayed 401 for an old token reuses the fresh token instead of rotating twice.
          if (config._tokenUsed === this.token) await this.refresh();
          if (version !== this.version) throw new Error('Session changed');
          return await http.request(config);
        } catch (failure) {
          if (version === this.version) this.clear();
          throw failure;
        }
      },
    );
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private setState(state: AuthState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private clear() {
    this.version++;
    this.token = undefined;
    this.setState({ status: 'anonymous', user: null });
  }
  private csrfHeaders() {
    const token = this.csrf();
    return token ? { 'X-CSRF-Token': token } : {};
  }

  private refresh(): Promise<string> {
    if (this.refreshFlight) return this.refreshFlight;
    const version = this.version;
    const flight = (async () => {
      const response = await this.authHttp.post(
        '/auth/refresh',
        {},
        { headers: this.csrfHeaders() },
      );
      const parsed = z
        .object({ data: z.object({ accessToken: z.string().min(1) }) })
        .parse(response.data);
      if (version !== this.version) throw new Error('Session changed');
      this.token = parsed.data.accessToken;
      return this.token;
    })();
    this.refreshFlight = flight;
    const cleanup = () => {
      if (this.refreshFlight === flight) this.refreshFlight = undefined;
    };
    void flight.then(cleanup, cleanup);
    return flight;
  }

  restore(): Promise<void> {
    if (this.bootstrapFlight) return this.bootstrapFlight;
    const version = this.version;
    this.bootstrapFlight = (async () => {
      if (!this.csrf()) {
        if (version === this.version) this.clear();
        return;
      }
      try {
        await this.refresh();
        const response = await this.http.get('/users/me');
        const user = z.object({ data: z.object({ user: userSchema }) }).parse(response.data)
          .data.user;
        if (version === this.version) this.setState({ status: 'authenticated', user });
      } catch {
        if (version === this.version) this.clear();
      }
    })();
    return this.bootstrapFlight;
  }

  async login(values: { email: string; password: string }) {
    await this.logoutFlight?.catch(() => undefined);
    // Finish any old cookie rotation before establishing the new family.
    await this.refreshFlight?.catch(() => undefined);
    const version = ++this.version;
    const response = await this.authHttp.post('/auth/login', values);
    const data = z
      .object({ data: z.object({ accessToken: z.string().min(1), user: userSchema }) })
      .parse(response.data).data;
    if (version !== this.version) throw new Error('Session changed');
    this.token = data.accessToken;
    this.setState({ status: 'authenticated', user: data.user });
  }

  async register(values: { email: string; password: string; firstName: string; lastName: string }) {
    // Registration does not authenticate: the API deliberately creates no session here.
    await this.authHttp.post('/auth/register', values);
  }

  logout(): Promise<void> {
    if (this.logoutFlight) return this.logoutFlight;
    const version = ++this.version;
    this.token = undefined;
    this.setState({ status: 'loading', user: null });
    const flight = (async () => {
      try {
        await this.refreshFlight?.catch(() => undefined);
        await this.authHttp.post('/auth/logout', {}, { headers: this.csrfHeaders() });
      } finally {
        if (version === this.version) this.setState({ status: 'anonymous', user: null });
      }
    })();
    this.logoutFlight = flight;
    const cleanup = () => {
      if (this.logoutFlight === flight) this.logoutFlight = undefined;
    };
    void flight.then(cleanup, cleanup);
    return flight;
  }

  dispose() {
    this.http.interceptors.request.eject(this.requestInterceptor);
    this.http.interceptors.response.eject(this.responseInterceptor);
    this.listeners.clear();
    this.token = undefined;
  }
}
