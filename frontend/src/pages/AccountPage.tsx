import { CircleCheck } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

export function AccountPage() {
  usePageTitle('Twoje konto');
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ['notification-preferences', user?.id];
  const path = '/users/me/notification-preferences';
  const preferences = useQuery({
    queryKey,
    enabled: Boolean(user?.id),
    queryFn: async () => (await api.get<{ data: { marketingUpdates: boolean } }>(path)).data.data,
  });
  const update = useMutation({
    mutationFn: async (marketingUpdates: boolean) =>
      (await api.patch<{ data: { marketingUpdates: boolean } }>(path, { marketingUpdates })).data
        .data,
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });
  return (
    <section className="reading-page">
      <span className="eyebrow">
        <CircleCheck size={16} aria-hidden="true" /> Jesteś u siebie
      </span>
      <h1>Cześć, {user?.firstName}.</h1>
      <p className="lead">Twoje konto jest gotowe.</p>
      <p>
        <Link className="button primary" to="/profile">
          Uzupełnij profil żywieniowy
        </Link>{' '}
        <Link className="button secondary" to="/deliveries">
          Moje dostawy
        </Link>
      </p>
      <dl className="account-details">
        <div>
          <dt>Imię i nazwisko</dt>
          <dd>
            {user?.firstName} {user?.lastName}
          </dd>
        </div>
        <div>
          <dt>Adres e-mail</dt>
          <dd>{user?.email}</dd>
        </div>
      </dl>
      <h2>Powiadomienia e-mail</h2>
      {preferences.isPending && <p role="status">Wczytuję ustawienia…</p>}
      {preferences.isError && (
        <button type="button" className="text-link" onClick={() => void preferences.refetch()}>
          Spróbuj ponownie wczytać ustawienia
        </button>
      )}
      {preferences.data && (
        <label>
          <input
            type="checkbox"
            checked={preferences.data.marketingUpdates}
            disabled={update.isPending}
            onChange={(event) => update.mutate(event.currentTarget.checked)}
          />{' '}
          Chcę otrzymywać wiadomości o nowościach
        </label>
      )}
      {update.isError && <p role="alert">Nie udało się zapisać ustawienia.</p>}
      {update.isSuccess && <p role="status">Zapisano ustawienie.</p>}
      <p>Potwierdzenia płatności i dostaw wysyłamy w związku z Twoim zamówieniem.</p>
    </section>
  );
}
