import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api/v1',
  withCredentials: true,
  timeout: 20000,
});

export const authApi = axios.create({
  baseURL: api.defaults.baseURL,
  withCredentials: true,
  timeout: 10000,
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
    const messages: Record<string, string> = {
      INVALID_CREDENTIALS: 'Nieprawidłowy e-mail lub hasło.',
      INVALID_CURRENT_PASSWORD: 'Obecne hasło jest nieprawidłowe.',
      PLAN_STALE: 'Oferta lub profil zmieniły się. Wygeneruj i zaakceptuj nowy jadłospis.',
      NUTRITION_PROFILE_REQUIRED: 'Uzupełnij profil żywieniowy, aby skorzystać z tej funkcji.',
      VALIDATION_ERROR: 'Sprawdź dane formularza i oznaczone pola.',
      FORBIDDEN: 'Twoje konto nie ma dostępu do tej operacji.',
      DELIVERY_DATE_UNAVAILABLE: 'Minął termin zmiany lub wybrana data jest niedostępna.',
      DELIVERY_DATE_OCCUPIED: 'Masz już dostawę z tego zamówienia w wybranym dniu.',
      REFUND_REQUIRES_REVIEW: 'Rozbieżność w płatności wymaga uzgodnienia ze Stripe.',
    };
    if (typeof code === 'string' && messages[code]) return messages[code];
    if (error.response?.status === 401) return 'Zaloguj się ponownie, aby kontynuować.';
    if (error.response?.status === 403) return 'Twoje konto nie ma dostępu do tej operacji.';
    if (error.response?.status === 429) return 'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.';
    if (error.response?.status === 409)
      return 'Dane zmieniły się. Odśwież widok i sprawdź je przed ponowieniem.';
    if (!error.response || error.response.status >= 500)
      return 'Połączenie z NutriPlan jest chwilowo niedostępne. Spróbuj ponownie.';
  }
  return fallback;
}
