import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api/v1',
  withCredentials: true,
  timeout: 20000,
});

api.interceptors.request.use((config) => {
  config.headers.set('X-Correlation-Id', globalThis.crypto.randomUUID());
  return config;
});

// Request identifiers returned by the server can be quoted when reporting a problem.
export function apiError(
  error: unknown,
  fallback = 'Nie udało się wykonać operacji. Spróbuj ponownie.',
) {
  if (axios.isAxiosError(error)) {
    const code: unknown = error.response?.data?.error?.code;
    if (code === 'INVALID_CREDENTIALS' || error.response?.status === 401)
      return 'Nieprawidłowy e-mail lub hasło.';
    if (error.response?.status === 429) return 'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.';
    if (error.response?.status === 409) return 'Dane zmieniły się lub taki wpis już istnieje.';
    if (!error.response || error.response.status >= 500)
      return 'Połączenie z NutriPlan jest chwilowo niedostępne. Spróbuj ponownie.';
  }
  return fallback;
}
