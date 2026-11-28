import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { z } from 'zod';
import { orderMealSlots } from '@nutriplan/contracts';
import { firstDeliveryDate, generateMealPlan } from '../api/meal-plans';
import { categoryLabels, getMeals, mealConflicts, pln, type Meal } from '../api/meals';
import { getProfile, type NutritionProfile } from '../api/profile';
import { apiError } from '../api/http';
import { ModalDialog } from '../components/ModalDialog';
import { MealMacros } from '../components/MealMacros';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import {
  loadWeekDraft,
  mealChoice,
  storeWeekDraft,
  weekChoiceCount,
  weekDraftDay,
  weekSlot,
} from '../lib/week-draft';

type Slot = (typeof orderMealSlots)[number];
const weekMealCount = 7 * orderMealSlots.length;

const violationLabels: Record<string, string> = {
  MEAL_UNAVAILABLE_OR_RESTRICTED: 'Danie jest niedostępne lub nie pasuje do profilu.',
  CALORIES_BELOW_MINIMUM: 'Suma kalorii jest poniżej zakresu zapisanego w profilu.',
  CALORIES_ABOVE_MAXIMUM: 'Suma kalorii przekracza zakres zapisany w profilu.',
  PROTEIN_BELOW_MINIMUM: 'Suma białka jest poniżej minimum planu.',
  FAT_ABOVE_MAXIMUM: 'Suma tłuszczu przekracza limit planu.',
  WEEKLY_REPEAT_LIMIT: 'Jedno z dań pojawia się zbyt często w tygodniu.',
  WEEKLY_BUDGET_EXCEEDED: 'Koszt przekracza tygodniowy budżet.',
};

function MealPicker({
  slot,
  close,
  choose,
  profile,
}: {
  slot: Slot;
  close: () => void;
  choose: (meal: Meal) => void;
  profile?: NutritionProfile | null;
}) {
  const [input, setInput] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const meals = useQuery({
    queryKey: ['menu', 'manual-option', slot, filter, page],
    queryFn: ({ signal }) =>
      getMeals({ page, category: slot, q: filter.length >= 2 ? filter : undefined }, signal),
    retry: false,
  });
  return (
    <ModalDialog titleId="manual-pick-title" close={close}>
      <h2 id="manual-pick-title">{categoryLabels[slot]}</h2>
      <form
        className="form-row"
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setFilter(input.trim());
        }}
      >
        <label className="form-field">
          Nazwa dania
          <input value={input} maxLength={100} onChange={(event) => setInput(event.target.value)} />
        </label>
        <button className="button secondary self-center" type="submit">
          Szukaj
        </button>
      </form>
      {meals.isPending && <p role="status">Wczytuję dania…</p>}
      {meals.isError && (
        <p role="alert">
          {apiError(meals.error)}{' '}
          <button className="text-link" onClick={() => void meals.refetch()}>
            Ponów
          </button>
        </p>
      )}
      {meals.data?.data.length === 0 && <p>Brak wyników.</p>}
      <ul className="manual-options">
        {meals.data?.data.map((meal) => {
          const conflicts = mealConflicts(meal, profile?.restrictions ?? []);
          const excluded = Object.values(conflicts).some((items) => items.length);
          return (
            <li key={meal.id}>
              <div>
                <strong>{meal.name}</strong>
                <p>{pln(meal.pricePln)}</p>
                <MealMacros meal={meal} />
                {excluded && <small>Danie nie pasuje do ograniczeń w profilu.</small>}
              </div>
              {!excluded && (
                <button
                  type="button"
                  className="text-link"
                  aria-label={`Wybierz ${meal.name}`}
                  onClick={() => choose(meal)}
                >
                  Wybierz
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!!meals.data && meals.data.meta.totalPages > 1 && (
        <div className="form-actions">
          <button className="text-link" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Poprzednia strona
          </button>
          <span>
            {page} / {meals.data.meta.totalPages}
          </span>
          <button
            className="text-link"
            disabled={page === meals.data.meta.totalPages}
            onClick={() => setPage(page + 1)}
          >
            Następna strona
          </button>
        </div>
      )}
      <button className="button secondary mt-4" onClick={close}>
        Zamknij
      </button>
    </ModalDialog>
  );
}

export function ManualMealPlanPage() {
  usePageTitle('Własny jadłospis');
  const { user } = useAuth();
  if (!user) return null;
  return <ManualWeek key={user.id} userId={user.id} />;
}

function ManualWeek({ userId }: { userId: string }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const recurring = params.get('weekly') === '1';
  const [draft, setDraft] = useState(() => loadWeekDraft(userId, recurring));
  const [active, setActive] = useState(0);
  const [picker, setPicker] = useState<Slot>();
  const profile = useQuery({
    queryKey: ['nutrition-profile', userId],
    queryFn: ({ signal }) => getProfile(signal),
    retry: false,
  });
  useEffect(() => storeWeekDraft(userId, draft), [draft, userId]);
  const count = weekChoiceCount(draft);
  const remaining = weekMealCount - count;
  const save = useMutation({
    mutationFn: () => {
      const selections = draft.days.map((day) =>
        Object.fromEntries(Object.entries(day).map(([slot, meal]) => [slot, meal.id])),
      );
      return generateMealPlan(draft.start, count ? selections : undefined);
    },
    onSuccess: async (plan) => {
      storeWeekDraft(userId, null);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['saved-meal-plans', userId] }),
        client.invalidateQueries({ queryKey: ['draft-meal-plans', userId] }),
      ]);
      navigate(`/meal-plan?id=${plan.id}`, { replace: true });
    },
  });
  const selected = draft.days[active];
  const dayMeals = Object.values(selected);
  const dayPrice = dayMeals.reduce((sum, meal) => sum + meal.pricePln, 0);
  const dayCalories = dayMeals.reduce((sum, meal) => sum + meal.calories, 0);
  const total = draft.days
    .flatMap((day) => Object.values(day))
    .reduce((sum, meal) => sum + meal.pricePln, 0);
  const validDate = z.iso.date().safeParse(draft.start).success;
  const ready = validDate && draft.start >= firstDeliveryDate() && !!profile.data;
  const failure = axios.isAxiosError(save.error) ? save.error.response?.data?.error : undefined;
  const details = failure?.details;
  const fillInfeasible = count > 0 && remaining > 0 && failure?.code === 'OPTIMIZER_INFEASIBLE';
  const violations = z
    .array(
      z.object({
        code: z.string(),
        day: z.int().min(1).max(7).optional(),
        slot: weekSlot.optional(),
      }),
    )
    .safeParse(details).data;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !save.isPending) save.mutate();
  };
  return (
    <section className="admin-page plan-page">
      <header className="plan-page-header">
        <div>
          <h1>Ułóż własny tydzień</h1>
          <p>Dodaj dania, które chcesz zachować. Możesz uzupełnić resztę automatycznie.</p>
        </div>
        <div className="form-actions">
          <Link className="text-link" to="/menu">
            Wróć do menu
          </Link>
          <Link className="text-link" to="/meal-plan/saved">
            Zapisane jadłospisy
          </Link>
          <Link className="text-link" to="/meal-plan">
            Zaplanuj dłuższy okres
          </Link>
        </div>
      </header>
      {profile.data === null && (
        <p className="notice">
          Przed zapisaniem tygodnia{' '}
          <Link to="/profile" className="text-link">
            uzupełnij profil żywieniowy
          </Link>
          .
        </p>
      )}
      {profile.isError && (
        <p role="alert" className="error-message">
          Nie udało się odczytać profilu.{' '}
          <button className="text-link" onClick={() => void profile.refetch()}>
            Ponów
          </button>
        </p>
      )}
      <form className="order-panel" onSubmit={submit}>
        <label className="form-field max-w-xs">
          Pierwszy dzień
          <input
            type="date"
            value={draft.start}
            required
            min={firstDeliveryDate()}
            disabled={save.isPending}
            onChange={(event) => {
              setDraft({ ...draft, start: event.target.value });
              save.reset();
            }}
          />
        </label>
        {recurring && (
          <p className="input-hint mb-4">
            Tydzień do subskrypcji musi zaczynać się w poniedziałek.
          </p>
        )}
        <nav className="manual-days" aria-label="Dni tygodnia">
          {draft.days.map((day, index) => (
            <button
              key={index}
              type="button"
              aria-pressed={active === index}
              onClick={() => setActive(index)}
            >
              <strong>{weekDraftDay(draft.start, index)}</strong>
              <span>{Object.keys(day).length} / 5</span>
            </button>
          ))}
        </nav>
        <h2 className="mt-5">Dania na dzień {active + 1}</h2>
        <ul className="manual-options">
          {orderMealSlots.map((slot) => (
            <li key={slot}>
              <div>
                <strong>{categoryLabels[slot]}</strong>
                <p>
                  {selected[slot]
                    ? `${selected[slot].name} · ${pln(selected[slot].pricePln)}`
                    : 'Wybierz danie z menu'}
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className="text-link"
                  disabled={save.isPending}
                  aria-label={`${selected[slot] ? 'Zmień' : 'Wybierz'} posiłek: ${categoryLabels[slot]}`}
                  onClick={() => setPicker(slot)}
                >
                  {selected[slot] ? 'Zmień' : 'Wybierz'}
                </button>
                {selected[slot] && (
                  <button
                    type="button"
                    className="text-link"
                    disabled={save.isPending}
                    aria-label={`Usuń posiłek: ${categoryLabels[slot]}`}
                    onClick={() => {
                      const day = { ...selected };
                      delete day[slot];
                      setDraft({
                        ...draft,
                        days: draft.days.map((entry, index) => (index === active ? day : entry)),
                      });
                      save.reset();
                    }}
                  >
                    Usuń
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {dayMeals.length > 0 && (
          <p className="input-hint">
            Wybrany dzień · {pln(dayPrice)} · {dayCalories} kcal
          </p>
        )}
        <div className="manual-progress">
          <label htmlFor="manual-week-progress">Wybrane dania</label>
          <span aria-hidden="true">
            {count} / {weekMealCount}
          </span>
          <progress id="manual-week-progress" value={count} max={weekMealCount} />
          <p>
            {count === 0
              ? 'Możesz wygenerować cały tydzień albo zacząć od wybrania dania.'
              : remaining > 0
                ? `Zachowamy Twój wybór i uzupełnimy puste miejsca (${remaining}).`
                : 'Wszystkie miejsca są uzupełnione. Możesz przejrzeć tydzień przed zamówieniem.'}
          </p>
          {(count > 0 || profile.data) && (
            <p>
              {count > 0 && (
                <>
                  Wybrane dania kosztują <strong>{pln(total)}</strong>
                </>
              )}
              {profile.data &&
                `${count > 0 ? ' · ' : ''}Budżet tygodniowy ${pln(profile.data.weeklyBudgetPln)}`}
            </p>
          )}
        </div>
        <p className="input-hint">
          Przy zapisie potwierdzimy bieżącą cenę i dostępność. Niedokończony wybór zostaje w tej
          karcie przeglądarki.
        </p>
        {save.isError && (
          <div className="error-message" role="alert">
            <p>
              {failure?.code === 'OPTIMIZER_TIMEOUT'
                ? 'Upłynął czas układania jadłospisu. Możesz ponowić próbę z tym samym wyborem.'
                : fillInfeasible
                  ? 'Nie udało się uzupełnić tygodnia przy tym wyborze. Zmień lub usuń część dań i spróbuj ponownie.'
                  : violations?.length
                    ? 'Popraw poniższe pozycje i sprawdź tydzień ponownie.'
                    : apiError(save.error)}
            </p>
            {!!violations?.length && (
              <ul className="list-disc pl-5">
                {violations.map(({ day, slot, code }, index) => (
                  <li key={index}>
                    {day ? `Dzień ${day}` : 'Tydzień'}
                    {slot ? ` · ${categoryLabels[slot]}` : ''}.{' '}
                    {violationLabels[code] ?? 'Sprawdź wybór dań.'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <button type="submit" className="button primary mt-4" disabled={!ready || save.isPending}>
          {save.isPending
            ? 'Przygotowuję tydzień…'
            : remaining === 0
              ? 'Przejrzyj tydzień'
              : count
                ? 'Uzupełnij i przejrzyj tydzień'
                : 'Wygeneruj tydzień'}
        </button>
      </form>
      {picker && (
        <MealPicker
          slot={picker}
          close={() => setPicker(undefined)}
          profile={profile.data}
          choose={(meal) => {
            setDraft({
              ...draft,
              days: draft.days.map((day, index) =>
                index === active ? { ...day, [picker]: mealChoice.parse(meal) } : day,
              ),
            });
            save.reset();
            setPicker(undefined);
          }}
        />
      )}
    </section>
  );
}
