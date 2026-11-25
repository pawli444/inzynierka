import { useMutation } from '@tanstack/react-query';
import axios from 'axios';
import { useLocation } from 'react-router-dom';
import { authApi } from '../api/http';
import { usePageTitle } from '../hooks/use-page-title';

export function UnsubscribePage() {
  usePageTitle('Wypisanie z nowości');
  const token = new URLSearchParams(useLocation().hash.slice(1)).get('token');
  const unsubscribe = useMutation({
    mutationFn: async () => authApi.post('/notifications/unsubscribe', { token }),
  });
  const invalid =
    axios.isAxiosError(unsubscribe.error) && unsubscribe.error.response?.status === 400;

  return (
    <section className="reading-page">
      <h1>Wypisanie z wiadomości o nowościach</h1>
      {unsubscribe.isSuccess ? (
        <p role="status">Wiadomości o nowościach zostały wyłączone.</p>
      ) : !token || invalid ? (
        <p role="alert">Link jest nieprawidłowy lub został już wykorzystany.</p>
      ) : (
        <>
          {unsubscribe.isError && <p role="alert">Nie udało się zapisać. Spróbuj ponownie.</p>}
          <button
            type="button"
            className="button primary"
            disabled={unsubscribe.isPending}
            onClick={() => unsubscribe.mutate()}
          >
            {unsubscribe.isPending ? 'Zapisuję…' : 'Wypisz mnie'}
          </button>
        </>
      )}
    </section>
  );
}
