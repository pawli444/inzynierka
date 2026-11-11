import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/use-page-title';

export function NotFoundPage() {
  usePageTitle('Nie znaleziono strony');
  return (
    <section className="reading-page">
      <span className="eyebrow">404</span>
      <h1>Ta strona gdzieś się zapodziała.</h1>
      <p className="lead">Sprawdź adres albo wróć do strony głównej.</p>
      <Link className="button primary" to="/">
        Wróć na początek
      </Link>
    </section>
  );
}
