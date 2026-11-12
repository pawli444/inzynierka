import { CircleCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

export function AccountPage() {
  usePageTitle('Twoje konto');
  const { user } = useAuth();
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
    </section>
  );
}
