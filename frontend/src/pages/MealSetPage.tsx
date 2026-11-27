import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { orderMealSlots } from '@nutriplan/contracts';
import { categoryLabels, pln } from '../api/meals';
import { demoMealSets } from '../lib/demo-meal-sets';
import { usePageTitle } from '../hooks/use-page-title';
import { NotFoundPage } from './NotFoundPage';

export function MealSetPage() {
  const { slug } = useParams();
  const set = demoMealSets.find((entry) => entry.slug === slug);
  usePageTitle(set?.name ?? 'Zestawy');
  if (!set) return <NotFoundPage />;

  return (
    <section className="meal-set-detail">
      <Link className="text-link inline-flex items-center gap-2" to="/#zestawy">
        <ArrowLeft size={16} aria-hidden="true" /> Wszystkie zestawy
      </Link>
      <header className="meal-set-feature" data-tone={set.tone}>
        <div>
          <p className="eyebrow">Zestaw pokazowy</p>
          <h1>{set.name}</h1>
          <p>{set.summary}</p>
          <p className="mt-3">
            <strong>{pln(set.dayPricePln)} / dzień</strong> · cena orientacyjna
          </p>
        </div>
        <img src={set.image} alt="" width="512" height="540" />
      </header>
      <div className="meal-set-content">
        <section aria-labelledby="sample-day">
          <h2 id="sample-day">Przykładowy dzień</h2>
          <dl className="meal-set-menu">
            {orderMealSlots.map((slot) => (
              <div key={slot}>
                <dt>{categoryLabels[slot]}</dt>
                <dd>{set.meals[slot]}</dd>
              </div>
            ))}
          </dl>
        </section>
        <aside className="meal-set-info" aria-labelledby="meal-set-info">
          <h2 id="meal-set-info">Co możesz zamówić?</h2>
          <p>
            To przykładowe zestawy i ceny. Dostępne dania i ich aktualne ceny znajdziesz w menu.
          </p>
          <Link className="button primary" to={set.menu}>
            Przejdź do menu <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </aside>
      </div>
    </section>
  );
}
