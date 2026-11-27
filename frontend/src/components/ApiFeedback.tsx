import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import axios, { type AxiosInstance } from 'axios';
import { api, authApi, apiError } from '../api/http';
export function ApiFeedback({ http = api }: { http?: AxiosInstance }) {
  const client = useQueryClient();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [reachable, setReachable] = useState(true);
  const [notices, setNotices] = useState<{ id: number; text: string }[]>([]);
  const [checking, setChecking] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const offline = () => setOnline(false),
      connected = () => setOnline(true);
    window.addEventListener('offline', offline);
    window.addEventListener('online', connected);
    const subscriptions = (http === api ? [api, authApi] : [http]).map((instance) => ({
      instance,
      interceptor: instance.interceptors.response.use(
        (response) => {
          setReachable(true);
          return response;
        },
        (error: unknown) => {
          if (axios.isCancel(error)) return Promise.reject(error);
          if (axios.isAxiosError(error)) {
            setReachable(!!error.response);
            // These statuses also represent normal bootstrap/absence flows handled by each page.
            if ([401, 404].includes(error.response?.status ?? 0)) return Promise.reject(error);
            if (
              error.response?.data?.error?.code === 'INVALID_MEAL_PLAN' &&
              error.config?.url === '/meal-plans/generate'
            )
              return Promise.reject(error);
          }
          const text = apiError(error),
            id = ++sequence.current;
          setNotices((current) =>
            current.some((notice) => notice.text === text)
              ? current
              : [...current.slice(-2), { id, text }],
          );
          const timer = setTimeout(() => {
            setNotices((current) => current.filter((notice) => notice.id !== id));
            timers.delete(timer);
          }, 10000);
          timers.add(timer);
          return Promise.reject(error);
        },
      ),
    }));
    return () => {
      subscriptions.forEach(({ instance, interceptor }) =>
        instance.interceptors.response.eject(interceptor),
      );
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', connected);
      timers.forEach(clearTimeout);
    };
  }, [http]);
  return (
    <>
      {(!online || !reachable) && (
        <div className="connection-banner" role="status">
          <p>
            {!online
              ? 'Brak połączenia z internetem. Sprawdź sieć; dane na ekranie mogą być nieaktualne.'
              : 'Nie można połączyć się z API NutriPlan. Sprawdź połączenie i odśwież dane.'}
          </p>
          <button
            className="button secondary"
            disabled={!online || checking}
            onClick={async () => {
              setChecking(true);
              try {
                await client.refetchQueries({ type: 'active' });
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? 'Sprawdzam…' : 'Odśwież dane'}
          </button>
        </div>
      )}
      {notices.length > 0 && (
        <aside className="toast-stack" aria-label="Powiadomienia">
          <ol>
            {notices.map((notice) => (
              <li key={notice.id}>
                <div role="alert">
                  <p>{notice.text}</p>
                  <button
                    className="text-link"
                    aria-label="Zamknij powiadomienie"
                    onClick={() =>
                      setNotices((current) => current.filter((item) => item.id !== notice.id))
                    }
                  >
                    Zamknij
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </aside>
      )}
    </>
  );
}
