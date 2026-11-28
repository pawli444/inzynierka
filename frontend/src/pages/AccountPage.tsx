import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  ChevronRight,
  CreditCard,
  Heart,
  KeyRound,
  Package,
  Repeat,
  Salad,
  Truck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { ChangePasswordForm } from '../components/ChangePasswordForm';
import { AddressBook } from '../components/AddressBook';

const planLinks = [
  { title: 'Profil żywieniowy', to: '/profile', icon: Salad },
  { title: 'Ulubione dania', to: '/menu?view=favorites', icon: Heart },
  { title: 'Zapisane jadłospisy', to: '/meal-plan/saved', icon: BookOpen },
];
const orderLinks = [
  { title: 'Moje zamówienia', to: '/orders', icon: Package },
  { title: 'Moje dostawy', to: '/deliveries', icon: Truck },
  { title: 'Moje płatności', to: '/account/payments', icon: CreditCard },
];
const subscriptionLink = { title: 'Moje subskrypcje', to: '/account/subscriptions', icon: Repeat };

function AccountLinks({
  id,
  title,
  links,
}: {
  id: string;
  title: string;
  links: typeof planLinks;
}) {
  return (
    <section className="account-card account-links" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <ul>
        {links.map(({ title, to, icon: Icon }) => (
          <li key={to}>
            <Link to={to}>
              <span className="account-icon">
                <Icon size={19} aria-hidden="true" />
              </span>
              <span>{title}</span>
              <ChevronRight size={18} className="account-chevron" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function EmailPreferences({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ['notification-preferences', userId];
  const path = '/users/me/notification-preferences';
  const preferences = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      (await api.get<{ data: { marketingUpdates: boolean } }>(path, { signal })).data.data,
  });
  const update = useMutation({
    mutationFn: async (marketingUpdates: boolean) =>
      (await api.patch<{ data: { marketingUpdates: boolean } }>(path, { marketingUpdates })).data
        .data,
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });
  const enabled = preferences.data?.marketingUpdates;
  return (
    <section className="account-card account-notifications" aria-labelledby="account-email-heading">
      <header className="account-card-header">
        <span className="account-icon">
          <Bell size={20} aria-hidden="true" />
        </span>
        <h2 id="account-email-heading">Powiadomienia e-mail</h2>
      </header>
      {preferences.isPending && (
        <p role="status" className="account-muted">
          Wczytuję ustawienia…
        </p>
      )}
      {preferences.isError && (
        <p role="alert" className="account-muted">
          Nie udało się wczytać ustawień.{' '}
          <button type="button" className="text-link" onClick={() => void preferences.refetch()}>
            Ponów
          </button>
        </p>
      )}
      {enabled !== undefined && (
        <div className="account-preference">
          <div>
            <label id="account-news-label" htmlFor="account-news" className="account-setting-title">
              Nowości i oferty
            </label>
            <p className="account-muted" id="account-news-description">
              Opcjonalne wiadomości od NutriPlan.
            </p>
          </div>
          <button
            id="account-news"
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-disabled={update.isPending || preferences.isError}
            aria-labelledby="account-news-label"
            aria-describedby="account-news-description"
            className="account-toggle"
            onClick={() => {
              if (!update.isPending && !preferences.isError) update.mutate(!enabled);
            }}
          >
            <span aria-hidden="true" />
          </button>
        </div>
      )}
      <div className="account-preference-feedback" role="status">
        {update.isPending ? 'Zapisuję ustawienie…' : update.isSuccess ? 'Zapisano ustawienie.' : ''}
      </div>
      {update.isError && (
        <p role="alert" className="account-preference-error">
          Nie udało się zapisać. Spróbuj ponownie.
        </p>
      )}
      <div className="account-order-email">
        <strong>Informacje o zamówieniu</strong>
        <p className="account-muted">
          Potwierdzenia płatności i dostaw wysyłamy niezależnie od ustawienia powyżej.
        </p>
      </div>
    </section>
  );
}

export function AccountPage() {
  usePageTitle('Moje konto');
  const { user } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);
  if (!user) return null;
  const initials = [user.firstName, user.lastName]
    .map((name) => Array.from(name.trim())[0])
    .join('');

  return (
    <section className="account-page">
      <header className="account-banner">
        <div>
          <h1>Moje konto</h1>
          <p>
            <strong>
              {user.firstName} {user.lastName}
            </strong>{' '}
            <span>{user.email}</span>
          </p>
        </div>
        <span className="account-avatar" aria-hidden="true">
          {initials}
        </span>
      </header>

      <div className="account-workspace">
        <div className="account-column">
          <nav className="account-nav" aria-label="Sprawy na koncie">
            <AccountLinks
              id="account-order-links"
              title="Zamówienia i rozliczenia"
              links={user.role === 'CLIENT' ? [...orderLinks, subscriptionLink] : orderLinks}
            />
            <AccountLinks id="account-plan-links" title="Jadłospis i profil" links={planLinks} />
          </nav>
          <AddressBook userId={user.id} />
        </div>

        <div className="account-column">
          <EmailPreferences key={user.id} userId={user.id} />
          <section className="account-card" aria-labelledby="account-security-heading">
            <header className="account-card-header">
              <span className="account-icon">
                <KeyRound size={20} aria-hidden="true" />
              </span>
              <h2 id="account-security-heading">Bezpieczeństwo</h2>
            </header>
            <button
              className="button secondary account-password-trigger"
              type="button"
              aria-haspopup="dialog"
              onClick={() => setPasswordOpen(true)}
            >
              Zmień hasło <ArrowUpRight size={17} aria-hidden="true" />
            </button>
          </section>
        </div>
      </div>
      {passwordOpen && <ChangePasswordForm close={() => setPasswordOpen(false)} />}
    </section>
  );
}
