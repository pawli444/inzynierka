import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { orderMealSlots } from '@nutriplan/contracts';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { categoryLabels, getMeals, pln } from '../api/meals';
import { ListSkeleton } from './ListSkeleton';

const portionSuffix = /\s+[-\u2013\u2014]\s+(klasyczna|lekka|sycąca)$/i;
const weight = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 });

export function HomeMenuPreview() {
  const [category, setCategory] = useState<(typeof orderMealSlots)[number]>('LUNCH');
  const categoryPath = `/menu?category=${category}`;
  const meals = useQuery({
    queryKey: ['menu', 'home-preview', category],
    queryFn: ({ signal }) => getMeals({ page: 1, category }, signal),
    select: ({ data }) => {
      const seen = new Set<string>();
      return data
        .map((meal) => ({
          ...meal,
          title: meal.name.replace(portionSuffix, ''),
          portion: meal.name.match(portionSuffix)?.[1],
        }))
        .filter(({ title }) => {
          if (seen.has(title)) return false;
          seen.add(title);
          return true;
        })
        .slice(0, 3);
    },
  });

  return (
    <section className="home-menu-preview" aria-labelledby="home-menu-heading">
      <h2 id="home-menu-heading">Co jest w menu?</h2>
      <div className="home-menu-categories" role="group" aria-label="Kategorie posiłków">
        {orderMealSlots.map((slot) => (
          <button
            key={slot}
            type="button"
            aria-pressed={category === slot}
            aria-controls="home-menu-results"
            onClick={() => setCategory(slot)}
          >
            {categoryLabels[slot]}
          </button>
        ))}
      </div>
      <div id="home-menu-results">
        {meals.isPending && (
          <ListSkeleton label={`Wczytuję podgląd menu. ${categoryLabels[category]}.`} />
        )}
        {meals.isError && !meals.data && (
          <p className="home-menu-message" role="alert">
            Nie udało się wczytać podglądu.{' '}
            <button className="text-link" type="button" onClick={() => void meals.refetch()}>
              Spróbuj ponownie
            </button>
          </p>
        )}
        {meals.data?.length === 0 && (
          <p className="home-menu-message" role="status">
            Brak dań w tej kategorii. Wybierz inną kategorię lub przejdź do pełnego menu.
          </p>
        )}
        {!!meals.data?.length && (
          <ul key={category} className="home-menu-list" aria-label={categoryLabels[category]}>
            {meals.data.map(({ id, title, portion, weightG, pricePln }) => (
              <li key={id}>
                <Link to={`${categoryPath}&meal=${id}`}>
                  <h3>{title}</h3>
                  <p>
                    {portion ? `Porcja ${portion} · ` : 'Porcja '}
                    {weight.format(weightG)} g
                  </p>
                  <div>
                    <strong>{pln(pricePln)}</strong>
                    <ArrowRight size={18} aria-hidden="true" />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Link className="home-menu-link text-link" to={meals.data?.length ? categoryPath : '/menu'}>
        {meals.data?.length ? 'Zobacz całą kategorię' : 'Przejdź do pełnego menu'}
        <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </section>
  );
}
