import { ServiceUnavailableError } from './errors.ts';

interface InternalClientOptions {
  baseUrl: string;
  serviceToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function createInternalClient({
  baseUrl,
  serviceToken = process.env.SERVICE_TOKEN,
  timeoutMs = 5000,
  fetchImpl = fetch,
}: InternalClientOptions): (path: string, options?: RequestInit) => Promise<Response> {
  if (!baseUrl) throw new TypeError('Internal service baseUrl is required');
  if (!serviceToken) throw new TypeError('SERVICE_TOKEN is required');

  return async function request(path: string, options: RequestInit = {}): Promise<Response> {
    const url = new URL(path, baseUrl);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers = new Headers(options.headers);
      headers.set('X-Service-Token', serviceToken);
      return await fetchImpl(url, {
        ...options,
        signal: options.signal ?? controller.signal,
        headers,
      });
    } catch {
      throw new ServiceUnavailableError('Internal service is unavailable');
    } finally {
      clearTimeout(timeout);
    }
  };
}
