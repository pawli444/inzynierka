import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/use-page-title';

export function HowItWorksPage() {
  usePageTitle('Jak to działa');
  return (
    <section className="reading-page">
      <span className="eyebrow">Od potrzeb do posiłków</span>
      <h1>Plan zaczyna się od Ciebie.</h1>
      <p className="lead">
        NutriPlan pomaga pogodzić cele żywieniowe, wybór dań i tygodniowy budżet.
      </p>
      <ol className="steps">
        <li>
          <h2>Uzupełnij profil</h2>
          <p>
            Wskaż cel, aktywność, alergeny oraz produkty, których unikasz. Na tej podstawie
            wyznaczamy cele kalorii i makroskładników.
          </p>
        </li>
        <li>
          <h2>Wygeneruj i sprawdź plan</h2>
          <p>
            Plan obejmuje 7 dni, po 5 posiłków dziennie. Przed akceptacją możesz sprawdzić dania,
            wartości odżywcze i koszt całego tygodnia.
          </p>
        </li>
        <li>
          <h2>Zaakceptuj i zamów</h2>
          <p>
            Zamówienie obejmuje pełny tydzień z planu. Pierwsza dostawa wymaga co najmniej 48 godzin
            wyprzedzenia. Przed zamówieniem ponownie sprawdzamy dostępność i ceny.
          </p>
        </li>
      </ol>
      <p className="notice">
        Planowanie żywienia nie zastępuje indywidualnej porady lekarza lub dietetyka.
      </p>
      <Link to="/" className="text-link">
        Wróć na początek →
      </Link>
    </section>
  );
}
