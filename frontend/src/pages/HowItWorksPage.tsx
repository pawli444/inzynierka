import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/use-page-title';

export function HowItWorksPage() {
  usePageTitle(
    'Jak to działa i ile kosztuje',
    'Sprawdź, jak ułożyć jadłospis NutriPlan, zamówić tydzień i zmienić termin dostawy.',
  );
  return (
    <section className="how-guide">
      <header className="how-guide-intro">
        <div>
          <h1>Jak działa NutriPlan?</h1>
          <p className="lead">
            NutriPlan pomaga pogodzić cele żywieniowe, wybór dań i tygodniowy budżet.
          </p>
        </div>
        <img src="/images/catering-hero.webp" alt="" width="1100" height="1100" />
      </header>
      <section aria-labelledby="planning-choice">
        <h2 id="planning-choice">Jak chcesz ułożyć tydzień?</h2>
        <div className="how-options">
          <article>
            <h3>Chcę wybrać swoje dania</h3>
            <p>
              Zacznij od ulubionego obiadu. Możesz dobrać wszystkie posiłki na 7 dni albo zostawić
              wolne miejsca do uzupełnienia.
            </p>
            <Link className="button primary" to="/meal-plan/manual">
              Ułóż własny tydzień
            </Link>
          </article>
          <article>
            <h3>Chcę gotową propozycję</h3>
            <p>
              Wybierz 7, 14 albo 28 dni. Aplikacja ułoży jadłospis na podstawie profilu i budżetu.
              Przed zamówieniem możesz wymienić dania.
            </p>
            <Link className="button secondary" to="/meal-plan">
              Zaplanuj jadłospis
            </Link>
          </article>
        </div>
      </section>
      <ol className="how-steps">
        <li>
          <h2>Uzupełnij profil</h2>
          <p>
            Wskaż cel, aktywność, alergeny oraz produkty, których unikasz. Na tej podstawie
            wyznaczamy cele kalorii i makroskładników.
          </p>
        </li>
        <li>
          <h2>Sprawdź swój tydzień</h2>
          <p>
            Przejrzyj skład, porcje i koszt posiłków dzień po dniu. Każdy tydzień akceptujesz
            osobno.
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
      <section className="how-price space-y-3" aria-labelledby="pricing-heading">
        <h2 id="pricing-heading" className="text-2xl font-semibold">
          Cennik
        </h2>
        <p>
          Każde danie ma cenę podaną w menu. Cena tygodnia to suma cen 35 posiłków z wybranego
          planu. Przed płatnością zobaczysz pełną kwotę z uwzględnieniem zastosowanego kodu
          rabatowego.
        </p>
        <Link to="/menu" className="text-link">
          Zobacz dania i aktualne ceny
        </Link>
      </section>
      <section className="space-y-3" aria-labelledby="faq-heading">
        <h2 id="faq-heading" className="text-2xl font-semibold">
          Częste pytania
        </h2>
        <details className="rounded-xl border border-brand/15 p-4">
          <summary className="cursor-pointer font-medium">Co mogę sprawdzić bez konta?</summary>
          <p className="mt-2">
            Menu, ceny i kalkulator kalorii. Konto jest potrzebne do zapisania profilu i zamówienia
            planu.
          </p>
        </details>
        <details className="rounded-xl border border-brand/15 p-4">
          <summary className="cursor-pointer font-medium">Czy mogę wymienić danie?</summary>
          <p className="mt-2">
            Tak. Przed akceptacją planu możesz wybrać inne danie i sprawdzić, jak zmieni się cały
            jadłospis.
          </p>
        </details>
        <details className="rounded-xl border border-brand/15 p-4">
          <summary className="cursor-pointer font-medium">
            Kiedy mogę wybrać cotygodniowe zamówienie?
          </summary>
          <p className="mt-2">
            W testowej kasie opcja pojawi się dla tygodnia od poniedziałku, jeśli odnowienia są
            włączone. Pierwszy tydzień wybierasz samodzielnie lub generujesz. Następne układamy z
            aktualnego menu i profilu z uwzględnieniem Twojego limitu płatności.
          </p>
        </details>
        <details className="rounded-xl border border-brand/15 p-4">
          <summary className="cursor-pointer font-medium">Czy mogę przełożyć dostawę?</summary>
          <p className="mt-2">
            W{' '}
            <Link className="text-link" to="/deliveries">
              Moich dostawach
            </Link>{' '}
            wybierz nową datę dla wybranego dnia. Możesz to zrobić co najmniej 48 godzin przed dniem
            dostawy UTC, dopóki dostawa jest zaplanowana i czeka na przypisanie do trasy.
          </p>
        </details>
        <details className="rounded-xl border border-brand/15 p-4">
          <summary className="cursor-pointer font-medium">
            Co jeśli nie da się ułożyć planu?
          </summary>
          <p className="mt-2">
            Aplikacja pokaże, co blokuje ułożenie planu, i zaproponuje zmianę ustawień, które możesz
            bezpiecznie dostosować, np. budżetu.
          </p>
        </details>
      </section>
      <p className="notice">
        Planowanie żywienia nie zastępuje indywidualnej porady lekarza lub dietetyka.
      </p>
      <Link to="/calculator" className="text-link">
        Otwórz kalkulator kalorii 18+
      </Link>
    </section>
  );
}
