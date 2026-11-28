import { memo, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, ShieldAlert, SlidersHorizontal, X } from 'lucide-react';
import { MAX_FAVORITE_MEALS } from '@nutriplan/contracts';
import { z } from 'zod';
import {
  getRecipes,
  getMeal,
  getFavoriteMealIds,
  saveFavoriteMeal,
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
import { ModalDialog } from '../components/ModalDialog';
import { MealMacros } from '../components/MealMacros';
import { MenuWeekPicker } from '../components/MenuWeekPicker';
import {
  loadWeekDraft,
  mealChoice,
  storeWeekDraft,
  weekChoiceCount,
  weekDraftDay,
  weekDraftStorageKey,
  type WeekDraft,
} from '../lib/week-draft';

const recipePhotos = import.meta.glob<string>('../assets/recipes/*.webp', {
  eager: true,
  import: 'default',
  query: '?url',
});

function MealImage({ meal }: { meal: Meal }) {
  const [failed, setFailed] = useState(false);
  const valid = meal.imageUrl && /^https?:\/\//i.test(meal.imageUrl);
  const src = valid ? meal.imageUrl : recipePhotos[`../assets/recipes/${meal.recipeKey}.webp`];
  if (!src || failed) return null;
  return (
    <div className="meal-photo">
      <img
        src={src}
        alt={valid ? meal.name : `Zdjęcie poglądowe: ${meal.name}`}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    </div>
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
  mealActions,
}: {
  id: string;
  close: () => void;
  restrictions: Restrictions;
  mealActions: (meal: Meal) => ReactNode;
}) {
  const validId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ['meal', id],
    queryFn: ({ signal }) => getMeal(id, signal),
    enabled: validId,
    retry: false,
  });
  return (
    <ModalDialog titleId="meal-detail-heading" close={close}>
      <button
        className="meal-dialog-close button secondary"
        type="button"
        onClick={close}
        aria-label="Zamknij szczegóły posiłku"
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
          {mealActions(query.data)}
          <MealMacros meal={query.data} />
          <p>
            {pln(query.data.pricePln)} · porcja {query.data.weightG} g
            {query.data.fiberG !== null ? ` · błonnik ${query.data.fiberG} g` : ''}
          </p>
          <h3>Składniki</h3>
          <ul>
            {query.data.ingredients.map((item) => (
              <li key={item.code}>
                {item.name} - {item.amountG} g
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
    </ModalDialog>
  );
}

const MealCard = memo(function MealCard({
  meal,
  restrictions,
  openMeal,
  actions,
  portionPicker,
  title = meal.name,
  addMeal,
}: {
  meal: Meal;
  restrictions: Restrictions;
  openMeal: (id: string) => void;
  actions: ReactNode;
  title?: string;
  portionPicker?: ReactNode;
  addMeal: (id: string) => void;
}) {
  return (
    <article className="meal-card">
      <MealImage key={meal.imageUrl} meal={meal} />
      <div className="meal-card-body">
        <p className="meal-category-label">{categoryLabels[meal.category]}</p>
        <div className="meal-card-heading">
          <h2>{title}</h2>
          <strong>{pln(meal.pricePln)}</strong>
        </div>
        {portionPicker}
        <p className="meal-allergen-summary">
          <strong>Alergeny</strong>{' '}
          {meal.allergens.map(({ name }) => name).join(', ') || 'Brak zadeklarowanych'}
        </p>
        <ConflictWarning meal={meal} restrictions={restrictions} />
        <MealMacros meal={meal} />
        <div className="meal-card-bottom">
          <button
            type="button"
            className="button primary"
            aria-label={`Dodaj do tygodnia: ${meal.name}`}
            onClick={() => addMeal(meal.id)}
          >
            Dodaj do tygodnia
          </button>
          <button
            className="text-link"
            type="button"
            onClick={() => openMeal(meal.id)}
            aria-label={`Szczegóły: ${meal.name}`}
          >
            Szczegóły
          </button>
          {actions}
        </div>
      </div>
    </article>
  );
});

function RecipeCard({
  portions,
  restrictions,
  openMeal,
  addMeal,
  favorite,
}: {
  portions: Meal[];
  restrictions: Restrictions;
  openMeal: (id: string) => void;
  addMeal: (id: string) => void;
  favorite: (meal: Meal) => ReactNode;
}) {
  const [selected, setSelected] = useState<string>();
  const meal =
    portions.find((item) => item.id === selected) ??
    portions.find((item) => item.portionLabel === 'klasyczna') ??
    portions[0];
  const title = meal.portionLabel
    ? meal.name.replace(/\s+[-\u2013\u2014]\s+(.+)$/, (suffix, label) =>
        label === meal.portionLabel ? '' : suffix,
      )
    : meal.name;
  return (
    <MealCard
      meal={meal}
      title={title}
      restrictions={restrictions}
      openMeal={openMeal}
      addMeal={addMeal}
      actions={favorite(meal)}
      portionPicker={
        meal.portionLabel || portions.length > 1 ? (
          <label className="recipe-portion">
            Porcja
            {portions.length === 1 ? (
              <strong>
                {meal.portionLabel} · {meal.weightG} g
              </strong>
            ) : (
              <select
                aria-label={`Porcja: ${title}`}
                value={meal.id}
                onChange={(event) => setSelected(event.target.value)}
              >
                {[...portions]
                  .sort((a, b) => a.weightG - b.weightG)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.portionLabel} · {item.weightG} g
                    </option>
                  ))}
              </select>
            )}
          </label>
        ) : undefined
      }
    />
  );
}

export function MenuPage() {
  usePageTitle('Menu');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<{ ownerId: string; week: WeekDraft }>();
  const [notice, setNotice] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilterCount = [
    'category',
    'dietTags',
    'maxPrice',
    'maxCalories',
    'minProtein',
  ].filter((key) => params.has(key)).length;
  const pendingAdd = z.uuid().safeParse(params.get('add')).data;
  const week = user
    ? selected?.ownerId === user.id
      ? selected.week
      : loadWeekDraft(user.id)
    : null;
  useEffect(() => {
    if (!user) return;
    const reload = (event: StorageEvent) => {
      if (event.key === null || event.key === weekDraftStorageKey(user.id))
        setSelected({ ownerId: user.id, week: loadWeekDraft(user.id) });
    };
    window.addEventListener('storage', reload);
    return () => window.removeEventListener('storage', reload);
  }, [user]);
  const chosen = week ? weekChoiceCount(week) : 0;
  const toAdd = useQuery({
    queryKey: ['meal', pendingAdd],
    queryFn: ({ signal }) => getMeal(pendingAdd!, signal),
    enabled: !!pendingAdd && !!user,
    retry: false,
  });
  const requestAdd = (id: string) => {
    const next = new URLSearchParams(params);
    next.delete('meal');
    next.set('add', id);
    if (user) setParams(next);
    else navigate('/login', { state: { from: `/menu?${next}` } });
  };
  const closeAdd = () =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('add');
        return next;
      },
      { replace: true },
    );
  const add = (meal: Meal, day: number) => {
    if (!week || !user) return;
    const updated = {
      ...week,
      days: week.days.map((slots, index) =>
        index === day ? { ...slots, [meal.category]: mealChoice.parse(meal) } : slots,
      ),
    };
    setSelected({ ownerId: user.id, week: updated });
    storeWeekDraft(user.id, updated);
    setNotice(`Dodano ${meal.name} · ${weekDraftDay(updated.start, day)}`);
    closeAdd();
  };
  const showingFavorites = !!user && params.get('view') === 'favorites';
  const client = useQueryClient();
  const favoritesKey = ['favorite-meals', user?.id];
  const favorites = useQuery({
    queryKey: favoritesKey,
    queryFn: ({ signal }) => getFavoriteMealIds(signal),
    enabled: !!user,
    retry: false,
  });
  const saveFavorite = useMutation({
    mutationFn: saveFavoriteMeal,
    onMutate: () => client.cancelQueries({ queryKey: favoritesKey }),
    onSuccess: (ids) => {
      client.setQueryData(favoritesKey, ids);
    },
  });
  const favoriteDetails = useQueries({
    queries: (showingFavorites ? (favorites.data ?? []) : []).map((id) => ({
      queryKey: ['meal', id],
      queryFn: ({ signal }: { signal: AbortSignal }) => getMeal(id, signal),
      retry: false,
    })),
  });
  const favoriteButton = (mealId: string, name: string, compact = false) => {
    const selected = !!favorites.data?.includes(mealId);
    return (
      <button
        type="button"
        className={compact ? 'meal-favorite compact-favorite' : 'meal-favorite button secondary'}
        aria-label={`${name}, ulubione`}
        aria-pressed={selected}
        disabled={
          !favorites.data ||
          saveFavorite.isPending ||
          (!selected && favorites.data.length >= MAX_FAVORITE_MEALS)
        }
        onClick={() => saveFavorite.mutate({ mealId, favorite: !selected })}
      >
        <Heart size={17} aria-hidden="true" />
        {!compact && (selected ? 'W ulubionych' : 'Do ulubionych')}
      </button>
    );
  };
  const mealActions = (meal: Meal) => (
    <div className="meal-personal-actions">
      {user && favoriteButton(meal.id, meal.name)}
      <button className="button primary" type="button" onClick={() => requestAdd(meal.id)}>
        Dodaj do tygodnia
      </button>
    </div>
  );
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
  const filterEntries = Object.fromEntries(
    [...params.entries()].filter(([key]) => !['meal', 'view', 'add'].includes(key)),
  );
  const parsed = mealFiltersSchema.strict().safeParse(filterEntries);
  const filterKey = JSON.stringify(filterEntries);
  const meals = useQuery({
    queryKey: ['menu', 'recipes', filterKey],
    queryFn: ({ signal }) => getRecipes(parsed.success ? parsed.data : { page: 1 }, signal),
    enabled: parsed.success && !showingFavorites,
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
    <section className="admin-page catalog-page">
      <h1>Nasze menu</h1>
      <div className="menu-order-bar">
        <div>
          <strong>Twój tydzień</strong>
          <p>
            {chosen ? `Wybrane dania · ${chosen} z 35` : 'Dodaj dania lub wygeneruj cały tydzień.'}
          </p>
          {notice && <p role="status">{notice}</p>}
        </div>
        <Link className="button primary" to="/meal-plan/manual">
          Przejdź do zamawiania
        </Link>
      </div>
      {user && (
        <nav className="meal-menu-views" aria-label="Widok menu">
          <button
            className="button secondary"
            type="button"
            aria-pressed={!showingFavorites}
            onClick={() => change('view', '')}
          >
            Wszystkie dania
          </button>
          <button
            className="button secondary"
            type="button"
            aria-pressed={showingFavorites}
            onClick={() => change('view', 'favorites')}
          >
            <Heart size={16} aria-hidden="true" /> Ulubione
            {favorites.data && ` (${favorites.data.length})`}
          </button>
        </nav>
      )}
      {user && (favorites.isError || saveFavorite.isError) && (
        <p role="alert" className="error-message">
          {apiError(
            favorites.error ?? saveFavorite.error,
            'Nie udało się zapisać lub wczytać ulubionych.',
          )}
          {favorites.isError && (
            <button type="button" className="text-link" onClick={() => void favorites.refetch()}>
              Ponów wczytywanie
            </button>
          )}
        </p>
      )}
      {favorites.data?.length === MAX_FAVORITE_MEALS && (
        <p className="input-hint mb-4">
          Masz {MAX_FAVORITE_MEALS} ulubionych dań. Usuń jedno, aby dodać kolejne.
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
          <Link
            className="text-link"
            to="/login"
            state={{ from: '/menu' + (params.size ? '?' + params.toString() : '') }}
          >
            Zaloguj się
          </Link>
          , aby zapisać ulubione dania i wybrać posiłek do jadłospisu.
        </p>
      )}
      {user && profile.isPending && <p role="status">Sprawdzam alergeny z profilu…</p>}
      {user && profile.isSuccess && !profile.data && (
        <p className="input-hint">
          Nie masz jeszcze profilu żywieniowego. W szczegółach każdego posiłku znajdziesz pełną
          listę alergenów.
        </p>
      )}
      {showingFavorites && (
        <section aria-label="Ulubione posiłki">
          <p className="input-hint mb-4">
            Ulubione dania pomagają dopasować propozycje. Możesz zapisać do {MAX_FAVORITE_MEALS}{' '}
            pozycji.
          </p>
          {favorites.isPending && <p role="status">Wczytuję ulubione dania…</p>}
          {favorites.data?.length === 0 && (
            <div className="order-panel">
              <p>Zapisz pierwsze danie serduszkiem w menu.</p>
              <button
                type="button"
                className="button secondary mt-3"
                onClick={() => change('view', '')}
              >
                Przeglądaj dania
              </button>
            </div>
          )}
          <div className="meal-grid">
            {favoriteDetails.map((query, index) => {
              const meal = query.data;
              const id = favorites.data![index]!;
              if (meal)
                return (
                  <MealCard
                    key={id}
                    meal={meal}
                    restrictions={restrictions}
                    openMeal={openMeal}
                    addMeal={requestAdd}
                    actions={user && favoriteButton(meal.id, meal.name, true)}
                  />
                );
              return (
                <div key={id} className="order-panel">
                  {query.isPending ? (
                    <p role="status">Wczytuję posiłek…</p>
                  ) : (
                    <>
                      <p>Nie udało się wczytać tego posiłku.</p>
                      {favoriteButton(id, `Niedostępny posiłek ${index + 1}`)}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {!showingFavorites && (
        <>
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
            <button
              type="button"
              className="menu-filter-toggle"
              aria-controls="catalog-filter-options"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <SlidersHorizontal size={16} aria-hidden="true" /> Filtry
              {activeFilterCount > 0 && ` (${activeFilterCount})`}
            </button>
            <div
              id="catalog-filter-options"
              className="catalog-filter-options"
              data-open={filtersOpen}
            >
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
              <details className="menu-extra-filters">
                <summary>
                  Cena i wartości odżywcze
                  {['maxPrice', 'maxCalories', 'minProtein'].some((key) => params.has(key))
                    ? ' (aktywne)'
                    : ''}
                </summary>
                <div className="menu-extra-fields">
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
                        change(
                          'maxCalories',
                          event.target.value === '1500' ? '' : event.target.value,
                        )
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
                          event.target.value
                            ? String(Math.round(Number(event.target.value) * 100))
                            : '',
                        )
                      }
                    />
                  </div>
                </div>
              </details>
            </div>
            {(!parsed.success ||
              Object.keys(filterEntries).some((key) => key !== 'page') ||
              search) && (
              <button className="text-link" type="button" onClick={reset}>
                Wyczyść filtry
              </button>
            )}
          </div>
          {!parsed.success && (
            <p className="error-message" role="alert">
              Adres strony zawiera nieprawidłowe filtry. Popraw je lub wyczyść.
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
                Liczba przepisów: {meals.data.meta.total}.
              </p>
              {meals.data.data.length ? (
                <div className="meal-grid">
                  {meals.data.data.map(({ key, portions }) => (
                    <RecipeCard
                      key={key}
                      portions={portions}
                      restrictions={restrictions}
                      openMeal={openMeal}
                      addMeal={requestAdd}
                      favorite={(meal) => user && favoriteButton(meal.id, meal.name, true)}
                    />
                  ))}
                </div>
              ) : (
                <p className="order-panel">
                  Nie znaleźliśmy posiłków dla tych filtrów. Zwiększ limit kalorii lub ceny albo
                  wyczyść filtry.
                </p>
              )}
              {meals.data.meta.totalPages > 1 && (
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
              )}
            </>
          )}
        </>
      )}
      {!pendingAdd && params.get('meal') && (
        <MealDetails
          id={params.get('meal')!}
          restrictions={restrictions}
          mealActions={mealActions}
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
      {pendingAdd && week && (
        <MenuWeekPicker
          key={pendingAdd}
          meal={toAdd.data}
          draft={week}
          pending={toAdd.isPending}
          failed={toAdd.isError}
          close={closeAdd}
          add={add}
        />
      )}
    </section>
  );
}
