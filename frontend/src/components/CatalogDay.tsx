import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { orderMealSlots } from '@nutriplan/contracts';
import { categoryLabels, getMeal, mealConflicts, pln } from '../api/meals';
import { getProfile } from '../api/profile';
import { useAuth } from '../contexts/AuthContext';
import { loadWeekDraft, mealChoice, storeWeekDraft, weekDraftDay } from '../lib/week-draft';

type Slot = (typeof orderMealSlots)[number];

export function CatalogDay({ slugs }: { slugs: Record<Slot, string> }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [day, setDay] = useState(0);
  const [message, setMessage] = useState('');
  const [checking, setChecking] = useState(false);
  const offer = useQuery({
    queryKey: ['menu', 'catalog-day', slugs],
    queryFn: async ({ signal }) =>
      Promise.all(
        orderMealSlots.map(async (slot) => {
          const meal = await getMeal(slugs[slot], signal);
          if (meal.category !== slot || !meal.dietTags.includes('VEGETARIAN'))
            throw new Error('Zmieniona oferta');
          return meal;
        }),
      ),
    retry: false,
  });
  const profile = useQuery({
    queryKey: ['nutrition-profile', user?.id],
    queryFn: ({ signal }) => getProfile(signal),
    enabled: !!user,
    retry: false,
  });
  const draft = user ? loadWeekDraft(user.id) : null;
  const occupied = Object.values(draft?.days[day] ?? {});
  const conflicts = (offer.data ?? []).filter((meal) =>
    Object.values(mealConflicts(meal, profile.data?.restrictions ?? [])).some(
      (list) => list.length > 0,
    ),
  );
  const ready = offer.isSuccess && profile.isSuccess && !conflicts.length;
  async function addDay() {
    if (!user || !draft || !ready || checking) return;
    setChecking(true);
    setMessage('');
    try {
      const [latest, currentProfile] = await Promise.all([offer.refetch(), profile.refetch()]);
      if (!latest.isSuccess || !currentProfile.isSuccess || !latest.data) return;
      const currentDraft = loadWeekDraft(user.id);
      if (
        JSON.stringify(currentDraft.days[day]) !== JSON.stringify(draft.days[day]) ||
        currentDraft.start !== draft.start
      ) {
        setMessage(
          'Rozpoczęty tydzień zmienił się w innej karcie. Sprawdź ponownie wybrany dzień.',
        );
        return;
      }
      if (JSON.stringify(latest.data) !== JSON.stringify(offer.data)) {
        setMessage('Oferta zmieniła się. Sprawdź aktualne porcje i ceny.');
        return;
      }
      if (
        latest.data.some((meal) =>
          Object.values(mealConflicts(meal, currentProfile.data?.restrictions ?? [])).some(
            (list) => list.length,
          ),
        )
      )
        return;
      currentDraft.days[day] = Object.fromEntries(
        latest.data.map((meal) => [meal.category, mealChoice.parse(meal)]),
      );
      storeWeekDraft(user.id, currentDraft);
      if (JSON.stringify(loadWeekDraft(user.id)) !== JSON.stringify(currentDraft)) {
        setMessage('Nie udało się zapisać wyboru w tej przeglądarce.');
        return;
      }
      navigate('/meal-plan/manual?day=' + (day + 1));
    } finally {
      setChecking(false);
    }
  }
  return (
    <div className="meal-set-content" id="dzien">
      <section aria-labelledby="catalog-day-title">
        <h2 id="catalog-day-title">Pięć posiłków na wybrany dzień</h2>
        {offer.isPending && <p role="status">Sprawdzam dzisiejszą ofertę…</p>}
        {offer.isError && (
          <p role="alert">
            Nie można teraz potwierdzić kompletu pięciu porcji.{' '}
            <button className="text-link" onClick={() => void offer.refetch()}>
              Sprawdź ponownie
            </button>
          </p>
        )}
        {offer.isSuccess && (
          <dl className="meal-set-menu">
            {offer.data.map((meal) => (
              <div key={meal.id}>
                <dt>{categoryLabels[meal.category]}</dt>
                <dd>
                  <Link className="text-link" to={'/menu?meal=' + meal.id}>
                    {meal.name}
                  </Link>
                  <p>
                    {meal.weightG} g · {pln(meal.pricePln)}
                  </p>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <aside className="meal-set-info">
        <h2>Dodaj ten dzień</h2>
        {offer.isSuccess && (
          <p>
            <strong>{pln(offer.data.reduce((sum, meal) => sum + meal.pricePln, 0))}</strong> za pięć
            posiłków
          </p>
        )}
        {user && draft ? (
          <>
            <label className="form-field">
              Dzień Twojego tygodnia
              <select
                value={day}
                disabled={checking}
                onChange={(event) => {
                  setDay(Number(event.target.value));
                  setMessage('');
                }}
              >
                {draft.days.map((_, index) => (
                  <option key={index} value={index}>
                    {weekDraftDay(draft.start, index)}
                  </option>
                ))}
              </select>
            </label>
            {occupied.length > 0 && (
              <p>Wybrany zestaw zastąpi: {occupied.map((meal) => meal.name).join(', ')}.</p>
            )}
            {profile.isError && (
              <p role="alert">
                Nie udało się sprawdzić profilu.{' '}
                <button className="text-link" onClick={() => void profile.refetch()}>
                  Ponów
                </button>
              </p>
            )}
            {conflicts.length > 0 && (
              <p role="alert">
                Z profilem kolidują: {conflicts.map((meal) => meal.name).join(', ')}.{' '}
                <Link to="/menu">Wybierz inne dania</Link>
              </p>
            )}
            {message && <p role="status">{message}</p>}
            <button
              className="button primary"
              disabled={!ready || checking}
              onClick={() => void addDay()}
            >
              {checking
                ? 'Sprawdzam ofertę…'
                : occupied.length
                  ? 'Zastąp wybrane posiłki zestawem'
                  : 'Dodaj ten dzień do tygodnia'}
            </button>
          </>
        ) : (
          <Link
            className="button primary"
            to="/login"
            state={{ from: location.pathname + '#dzien' }}
          >
            Zaloguj się i wybierz dzień
          </Link>
        )}
      </aside>
    </div>
  );
}
