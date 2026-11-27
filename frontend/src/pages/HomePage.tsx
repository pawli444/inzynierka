import { ArrowRight, CalendarDays, CakeSlice, ChefHat, Truck } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getMeals, pln } from '../api/meals';
import { usePageTitle } from '../hooks/use-page-title';
import { demoMealSets } from '../lib/demo-meal-sets';

const steps = [
  {
    title: 'Wybierz tydzień',
    text: 'Ustaw pierwszy dzień. Do pierwszej dostawy potrzeba 48 godzin wyprzedzenia.',
    icon: CalendarDays,
  },
  {
    title: 'Ułóż jadłospis',
    text: 'Sprawdź dania, alergeny i podsumowanie całego tygodnia. Widzisz, co zamawiasz i ile kosztuje każdy dzień.',
    icon: ChefHat,
  },
  {
    title: 'Zamów i śledź dostawy',
    text: 'Zamawiasz jeden tydzień naraz. Terminy i ich statusy znajdziesz na swoim koncie.',
    icon: Truck,
  },
];

export function HomePage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== '#zestawy') return;
    const frame = requestAnimationFrame(() => document.getElementById('zestawy')?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [hash]);
  usePageTitle(
    'Catering dopasowany do Twojego kalendarza',
    'Poznaj menu NutriPlan i ułóż jadłospis. Przejrzyj posiłki i sprawdź cenę przed zamówieniem.',
  );
  const meals = useQuery({
    queryKey: ['menu', 'home-lunches'],
    queryFn: ({ signal }) => getMeals({ page: 1, category: 'LUNCH' }, signal),
    select: (result) => {
      const shown = new Set<string>();
      return result.data
        .filter(({ name }) => {
          const dish = name.replace(/\s+[-–]\s+(klasyczna|lekka|sycąca)$/i, '');
          if (shown.has(dish)) return false;
          shown.add(dish);
          return true;
        })
        .slice(0, 3);
    },
  });
  return (
    <>
      <section className="catering-hero">
        <div className="catering-hero-copy">
          <h1>
            Twój tydzień <em>na talerzu.</em>
          </h1>
          <p>Zacznij od dań, które lubisz, albo pozwól aplikacji ułożyć cały jadłospis.</p>
          <div className="catering-hero-actions">
            <Link className="button catering-primary" to="/menu">
              Zobacz menu <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <a className="text-link" href="#zestawy">
              Gotowe zestawy
            </a>
          </div>
        </div>
        <img
          className="catering-hero-photo"
          src="/images/catering-hero.webp"
          alt="Dwa pudełka z gotowymi posiłkami, pieczonymi warzywami i świeżymi ziołami"
          width="1100"
          height="1100"
        />
      </section>
      <section id="zestawy" className="catering-guide" aria-labelledby="meal-sets-heading">
        <div className="offer-section-heading">
          <h2 id="meal-sets-heading">Gotowe zestawy</h2>
          <p>Trzy pomysły na cały dzień. Menu i ceny są przykładowe.</p>
        </div>
        <div className="meal-set-grid">
          {demoMealSets.map((set) => (
            <article className="meal-set-card" data-tone={set.tone} key={set.slug}>
              <Link to={`/zestawy/${set.slug}`} aria-label={`Zobacz zestaw ${set.name}`}>
                <img src={set.image} alt="" width="512" height="540" loading="lazy" />
                <div className="meal-set-card-copy">
                  <h3>{set.name}</h3>
                  <p>{set.summary}</p>
                  <div className="meal-set-price">
                    <span>
                      <strong>{pln(set.dayPricePln)}</strong> / dzień
                    </span>
                    <ArrowRight size={21} aria-hidden="true" />
                  </div>
                </div>
              </Link>
            </article>
          ))}
        </div>
      </section>
      <section className="dessert-banner" aria-labelledby="dessert-heading">
        <CakeSlice size={38} aria-hidden="true" />
        <div>
          <h2 id="dessert-heading">Coś na deser?</h2>
          <p>Przejrzyj podwieczorki. Skład i wartości odżywcze sprawdzisz przy każdym daniu.</p>
        </div>
        <Link className="button secondary" to="/menu?category=SNACK">
          Zobacz desery <ArrowRight size={18} aria-hidden="true" />
        </Link>
      </section>
      <section className="catering-guide" aria-labelledby="lunch-heading">
        <div className="catering-section-heading">
          <h2 id="lunch-heading">Co jest w menu?</h2>
          <Link className="text-link" to="/menu">
            Pełne menu
          </Link>
        </div>
        {meals.isPending && <p role="status">Sprawdzam dostępne obiady…</p>}
        {meals.isError && <p>Nie udało się pobrać podglądu menu.</p>}
        {meals.data?.length === 0 && (
          <p>Brak dostępnych obiadów. Sprawdź pozostałe kategorie w menu.</p>
        )}
        <div className="catering-guide-grid">
          {meals.data?.map((meal) => (
            <article key={meal.id} className="home-meal">
              <h3>
                <Link className="text-link" to={`/menu?category=LUNCH&meal=${meal.id}`}>
                  {meal.name}
                </Link>
              </h3>
              <p>{meal.description}</p>
              <strong>{pln(meal.pricePln)}</strong>
            </article>
          ))}
        </div>
      </section>
      <section className="catering-guide" aria-labelledby="guide-heading">
        <h2 id="guide-heading">Od menu do dostawy</h2>
        <ol className="catering-guide-grid">
          {steps.map(({ title, text, icon: Icon }) => (
            <li key={title}>
              <article>
                <Icon size={24} aria-hidden="true" />
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            </li>
          ))}
        </ol>
      </section>
      <section className="reading-page !py-8" aria-labelledby="home-faq">
        <h2 id="home-faq" className="mb-4 text-2xl font-semibold">
          Przed pierwszym zamówieniem
        </h2>
        <details className="order-panel mb-3">
          <summary>Jak obliczana jest cena?</summary>
          <p>
            Dodajemy ceny 35 posiłków z wybranego tygodnia. Kwotę zamówienia i ewentualny rabat
            zobaczysz przed płatnością.
          </p>
        </details>
        <details className="order-panel mb-3">
          <summary>Czy mogę zmienić dzień dostawy?</summary>
          <p>
            Tak, w panelu Moje dostawy, przed przypisaniem kuriera i co najmniej 48 godzin przed
            dniem dostawy.
          </p>
        </details>
        <details className="order-panel">
          <summary>Czy za zamówienie zostanę obciążony?</summary>
          <p>
            To wersja demonstracyjna. Zamówienia i płatności są testowe, bez realnych obciążeń i
            dostaw.
          </p>
        </details>
      </section>
    </>
  );
}
