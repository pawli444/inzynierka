import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/use-page-title';
export function ForbiddenPage() {
  usePageTitle('Brak dostępu');
  return (
    <section className="reading-page">
      <h1>Brak dostępu</h1>
      <p>Twoje konto nie ma uprawnień do tej części aplikacji.</p>
      <Link className="button secondary" to="/account">
        Wróć do konta
      </Link>
    </section>
  );
}
