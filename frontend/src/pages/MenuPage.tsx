import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ShieldAlert, Utensils, X } from 'lucide-react';
import { z } from 'zod';
import {
  getMeals,
  getMeal,
  mealFiltersSchema,
  mealConflicts,
  categoryLabels,
  dietLabels,
  pln,
  type Meal,
} from '../api/meals';
import { getProfile } from '../api/profile';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { apiError } from '../api/http';

function MealImage({ meal }: { meal: Meal }) {
  const [failed, setFailed] = useState(false);
  const valid = meal.imageUrl && /^https?:\/\//i.test(meal.imageUrl);
  return (
    <div className="meal-photo">
      {valid && !failed ? (
        <img
          src={meal.imageUrl!}
          alt={meal.name}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>
          <Utensils size={32} aria-hidden="true" />
          <small>Zdjęcie niedostępne</small>
        </span>
      )}
    </div>
  );
}
function MacroList({ meal }: { meal: Meal }) {
  return (
    <dl className="meal-macros">
      {[
        ['Kalorie', `${meal.calories} kcal`],
        ['Białko', `${meal.proteinG} g`],
        ['Węglowodany', `${meal.carbsG} g`],
        ['Tłuszcze', `${meal.fatG} g`],
      ].map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
type Restrictions = { type: string; value: string }[];
const noRestrictions: Restrictions = [];
function ConflictWarning({ meal, restrictions }: { meal: Meal; restrictions: Restrictions }) {
  const conflicts = mealConflicts(meal, restrictions);
  return (
    <>
      {conflicts.allergens.length > 0 && (
        <p className="meal-warning">
          <ShieldAlert size={16} aria-hidden="true" />
          Alergeny z Twojego profilu: {conflicts.allergens.map((a) => a.name).join(', ')}.
        </p>
      )}
      {(conflicts.diets.length > 0 || conflicts.ingredients.length > 0) && (
        <p className="meal-warning">Posiłek nie odpowiada wszystkim preferencjom z profilu.</p>
      )}
    </>
  );
}
function MealDetails({
  id,
  close,
  restrictions,
}: {
  id: string;
  close: () => void;
  restrictions: Restrictions;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const validId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ['meal', id],
    queryFn: ({ signal }) => getMeal(id, signal),
    enabled: validId,
    retry: false,
  });
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="meal-dialog"
      aria-labelledby="meal-detail-heading"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <button
        className="meal-dialog-close button secondary"
        type="button"
        onClick={close}
        aria-label="Zamknij szczegóły posiłku"
        autoFocus
      >
        <X size={18} aria-hidden="true" />
      </button>
      <h2 id="meal-detail-heading">{query.data?.name ?? 'Szczegóły posiłku'}</h2>
      {!validId || query.isError ? (
        <p className="error-message" role="alert">
          Nie udało się wczytać posiłku. Mógł zostać wycofany z menu.
        </p>
      ) : query.isPending ? (
        <p role="status">Wczytuję szczegóły…</p>
      ) : (
        <>
          <MealImage key={query.data.imageUrl} meal={query.data} />
          <p>{query.data.description}</p>
          <ConflictWarning meal={query.data} restrictions={restrictions} />
          <MacroList meal={query.data} />
          <p>
            {pln(query.data.pricePln)} · porcja {query.data.weightG} g
            {query.data.fiberG !== null ? ` · błonnik ${query.data.fiberG} g` : ''}
          </p>
          <h3>Składniki</h3>
          <ul>
            {query.data.ingredients.map((item) => (
              <li key={item.code}>
                {item.name} — {item.amountG} g
              </li>
            ))}
          </ul>
          <h3>Alergeny</h3>
          <p>
            {query.data.allergens.map((item) => item.name).join(', ') ||
              'Brak zadeklarowanych alergenów.'}
          </p>
          <h3>Typy diety</h3>
          <p>
            {query.data.dietTags
              .map((value) => dietLabels[value as keyof typeof dietLabels] ?? value)
              .join(', ') || 'Standardowa'}
          </p>
        </>
      )}
    </dialog>
  );
}

const MealCard = memo(function MealCard({
  meal,
  restrictions,
  openMeal,
}: {
  meal: Meal;
  restrictions: Restrictions;
  openMeal: (id: string) => void;
}) {
  return (
    <article className="meal-card">
      <MealImage key={meal.imageUrl} meal={meal} />
      <div className="meal-card-body">
        <p className="eyebrow">{categoryLabels[meal.category]}</p>
        <h2>{meal.name}</h2>
        <p>{meal.description}</p>
        <ConflictWarning meal={meal} restrictions={restrictions} />
        <MacroList meal={meal} />
        <div className="meal-card-bottom">
          <strong>{pln(meal.pricePln)}</strong>
          <button
            className="button secondary"
            type="button"
            onClick={() => openMeal(meal.id)}
            aria-label={`Szczegóły: ${meal.name}`}
          >
            Szczegóły
          </button>
        </div>
      </div>
    </article>
  );
});

export function MenuPage() {
  usePageTitle('Menu');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const searchInUrl = params.get('q') ?? '';
  const [search, setSearch] = useState(searchInUrl);
  useEffect(() => setSearch(searchInUrl), [searchInUrl]);
  const searchTerm = search.trim();
  const searchTooShort = searchTerm.length === 1;
  useEffect(() => {
    if (searchTerm === searchInUrl || searchTooShort || searchTerm.length > 100) return;
    const timer = setTimeout(
      () =>
        setParams(
          (previous) => {
            const next = new URLSearchParams(previous);
            if (searchTerm) next.set('q', searchTerm);
            else next.delete('q');
            next.delete('page');
            next.delete('meal');
            return next;
          },
          { replace: true },
        ),
      300,
    );
    return () => clearTimeout(timer);
  }, [searchTerm, searchTooShort, searchInUrl, setParams]);
  const filterEntries = Object.fromEntries([...params.entries()].filter(([key]) => key !== 'meal'));
  const parsed = mealFiltersSchema.strict().safeParse(filterEntries);
  const filterKey = JSON.stringify(filterEntries);
  const meals = useQuery({
    queryKey: ['menu', filterKey],
    queryFn: ({ signal }) => getMeals(parsed.success ? parsed.data : { page: 1 }, signal),
    enabled: parsed.success,
    retry: false,
  });
  const profile = useQuery({
    queryKey: ['menu-profile', user?.id],
    queryFn: ({ signal }) => getProfile(signal),
    enabled: !!user,
    retry: false,
  });
  const restrictions = profile.data?.restrictions ?? noRestrictions;
  const openMeal = useCallback(
    (id: string) =>
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        next.set('meal', id);
        return next;
      }),
    [setParams],
  );
  const change = (key: string, value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      if (key !== 'page') next.delete('page');
      next.delete('meal');
      return next;
    });
  const reset = () => {
    setSearch('');
    setParams({});
  };
  return (
    <section className="admin-page">
      <span className="eyebrow">Wybierz coś dla siebie</span>
      <h1>Nasze menu</h1>
      <p className="lead">Sprawdź skład, wartości odżywcze i cenę każdego posiłku.</p>
      <div className="menu-filters order-panel" aria-label="Filtry menu">
        <div className="form-field">
          <label htmlFor="meal-search">Szukaj posiłku lub składnika</label>
          <input
            id="meal-search"
            type="search"
            maxLength={100}
            aria-describedby={searchTooShort ? 'meal-search-hint' : undefined}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {searchTooShort && (
            <p id="meal-search-hint" className="input-hint">
              Wpisz co najmniej 2 znaki.
            </p>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="meal-category">Kategoria</label>
          <select
            id="meal-category"
            value={params.get('category') ?? ''}
            onChange={(event) => change('category', event.target.value)}
          >
            <option value="">Wszystkie</option>
            {Object.entries(categoryLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="meal-diet">Dieta</label>
          <select
            id="meal-diet"
            value={params.get('dietTags') ?? ''}
            onChange={(event) => change('dietTags', event.target.value)}
          >
            <option value="">Wszystkie</option>
            {Object.entries(dietLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="meal-calories">
            Maksymalnie kalorii: {params.get('maxCalories') ?? 1500} kcal
          </label>
          <input
            id="meal-calories"
            type="range"
            min={50}
            max={1500}
            step={10}
            value={params.get('maxCalories') ?? 1500}
            onChange={(event) =>
              change('maxCalories', event.target.value === '1500' ? '' : event.target.value)
            }
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-protein">Minimum białka (g)</label>
          <input
            id="meal-protein"
            type="number"
            min={0}
            max={999.99}
            step={0.1}
            value={params.get('minProtein') ?? ''}
            onChange={(event) => change('minProtein', event.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-price">Maksymalna cena (zł)</label>
          <input
            id="meal-price"
            type="number"
            min={0.01}
            max={10000}
            step={0.01}
            value={params.has('maxPrice') ? Number(params.get('maxPrice')) / 100 : ''}
            onChange={(event) =>
              change(
                'maxPrice',
                event.target.value ? String(Math.round(Number(event.target.value) * 100)) : '',
              )
            }
          />
        </div>
        <button className="button secondary" type="button" onClick={reset}>
          Wyczyść filtry
        </button>
      </div>
      {!parsed.success && (
        <p className="error-message" role="alert">
          Adres strony zawiera nieprawidłowe filtry. Popraw je lub wyczyść.
        </p>
      )}
      {user && profile.isError && (
        <p className="error-message" role="alert">
          Nie udało się sprawdzić profilu. Oznaczenia zgodności są chwilowo niedostępne.{' '}
          <button type="button" className="text-link" onClick={() => void profile.refetch()}>
            Ponów sprawdzenie profilu
          </button>
        </p>
      )}
      {!user && (
        <p className="input-hint">
          Zaloguj się i uzupełnij profil, aby zobaczyć ostrzeżenia o własnych alergenach.
        </p>
      )}
      {user && profile.isPending && <p role="status">Sprawdzam alergeny z profilu…</p>}
      {user && profile.isSuccess && !profile.data && (
        <p className="input-hint">
          Nie masz jeszcze profilu żywieniowego. W szczegółach każdego posiłku znajdziesz pełną
          listę alergenów.
        </p>
      )}
      {parsed.success && meals.isPending && (
        <div className="meal-grid" role="status" aria-label="Wczytuję menu">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="meal-skeleton" aria-hidden="true" />
          ))}
        </div>
      )}
      {meals.isError && (
        <p className="error-message" role="alert">
          {apiError(meals.error)}{' '}
          <button className="text-link" type="button" onClick={() => void meals.refetch()}>
            Ponów wczytywanie menu
          </button>
        </p>
      )}
      {parsed.success && meals.data && (
        <>
          <p className="input-hint" role="status">
            Znaleziono posiłków: {meals.data.meta.total}.
          </p>
          {meals.data.data.length ? (
            <div className="meal-grid">
              {meals.data.data.map((meal) => (
                <MealCard
                  key={meal.id}
                  meal={meal}
                  restrictions={restrictions}
                  openMeal={openMeal}
                />
              ))}
            </div>
          ) : (
            <p className="order-panel">
              Nie znaleźliśmy posiłków dla tych filtrów. Zwiększ limit kalorii lub ceny albo wyczyść
              filtry.
            </p>
          )}
          <nav className="menu-pagination" aria-label="Strony menu">
            <button
              className="button secondary"
              disabled={meals.data.meta.page <= 1}
              onClick={() => change('page', String(meals.data!.meta.page - 1))}
            >
              Poprzednia
            </button>
            <span>
              Strona {meals.data.meta.page} z {Math.max(1, meals.data.meta.totalPages)}
            </span>
            <button
              className="button secondary"
              disabled={meals.data.meta.page >= meals.data.meta.totalPages}
              onClick={() => change('page', String(meals.data!.meta.page + 1))}
            >
              Następna
            </button>
          </nav>
        </>
      )}
      {params.get('meal') && (
        <MealDetails
          id={params.get('meal')!}
          restrictions={restrictions}
          close={() =>
            setParams(
              (previous) => {
                const next = new URLSearchParams(previous);
                next.delete('meal');
                return next;
              },
              { replace: true },
            )
          }
        />
      )}
    </section>
  );
}
