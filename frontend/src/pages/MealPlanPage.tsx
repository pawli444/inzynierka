import { ListSkeleton } from '../components/ListSkeleton';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, Lock, LockOpen, Utensils } from 'lucide-react';
import { MealSwapDialog } from '../components/MealSwapDialog';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { z } from 'zod';
import { orderMealSlots } from '@nutriplan/contracts';
import {
  getPlanBundle,
  getDraftPlans,
  savedPeriodKey,
  generateMealPlan,
  acceptMealPlan,
  firstDeliveryDate,
  firstSubscriptionMonday,
  swapDraftMeal,
  reoptimizeDraft,
  undoDraftEdit,
  type PlanBundle,
} from '../api/meal-plans';
import { categoryLabels, getMeal, pln, type Meal } from '../api/meals';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { planDiagnostic } from '../lib/plan-diagnostic';
import { apiError } from '../api/http';

const periods = [
  { weeks: 1, label: '1 tydzień', days: 7 },
  { weeks: 2, label: '2 tygodnie', days: 14 },
  { weeks: 4, label: '4 tygodnie', days: 28 },
];
const shortDay = new Intl.DateTimeFormat('pl-PL', { weekday: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('pl-PL', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
function dateAfter(start: string, days: number) {
  const date = new Date(start);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type DraftCommand =
  | { type: 'reoptimize'; day: number }
  | { type: 'swap'; itemId: string; mealId: string; expectedPreview: string }
  | { type: 'undo' };

function editError(error: unknown) {
  if (axios.isAxiosError(error)) {
    if (error.response?.data?.error?.code === 'PLAN_PREVIEW_CHANGED')
      return 'Wynik podmiany zmienił się. Ponownie pokaż wpływ zmiany.';
    if (error.response?.data?.error?.code === 'PLAN_STALE')
      return 'Profil lub menu zmieniły się. Wygeneruj świeży jadłospis.';
    if (error.response?.status === 409) return 'Odśwież szkic i ponów operację.';
    if (error.response?.status === 422)
      return 'Dla tego wyboru brakuje planu spełniającego zapisane warunki.';
  }
  return apiError(error, 'Nie udało się zmienić szkicu. Spróbuj ponownie.');
}
const formatDate = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(value));
function planError(error: unknown) {
  const diagnosis = planDiagnostic(error);
  if (diagnosis) return diagnosis;
  if (axios.isAxiosError(error)) {
    const code = error.response?.data?.error?.code;
    if (code === 'NUTRITION_PROFILE_REQUIRED')
      return 'Najpierw uzupełnij profil żywieniowy, abyśmy mogli dobrać posiłki do Twoich potrzeb.';
    if (error.response?.status === 422)
      return 'Nie udało się dobrać posiłków spełniających wszystkie warunki. Sprawdź dostępne dania. Zachowaj wykluczenia wynikające z alergii.';
    if (error.response?.status === 504)
      return 'Obliczenia trwały zbyt długo. Nie mamy potwierdzonego jadłospisu gotowego do zamówienia. Spróbuj ponownie.';
    if (error.response?.status === 409)
      return 'Profil, menu lub status planu zmieniły się. Wygeneruj nowy plan i zaakceptuj go ponownie.';
  }
  return apiError(
    error,
    'Nie udało się potwierdzić poprawności jadłospisu. Spróbuj ponownie; ten widok nie pozwala jeszcze złożyć zamówienia.',
  );
}
function TargetBar({
  label,
  actual,
  target,
  unit,
}: {
  label: string;
  actual: number;
  target: number;
  unit: string;
}) {
  const ratio = actual / target,
    gap = Math.abs(ratio - 1),
    labelValue = `${label}: ${Math.round(actual)} / ${Math.round(target)} ${unit}`;
  return (
    <div className="plan-target">
      <span>{labelValue}</span>
      <meter
        min={0}
        max={Math.max(target * 1.5, actual)}
        value={actual}
        optimum={target}
        low={target * 0.9}
        high={target * 1.1}
        aria-label={labelValue}
        className={gap <= 0.1 ? 'target-within' : gap <= 0.2 ? 'target-near' : 'target-far'}
      />
      <small>{Math.round(ratio * 100)}% celu</small>
    </div>
  );
}
export function MealPlanPage() {
  usePageTitle('Twój jadłospis');
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams(),
    id = params.get('id');
  const recurring = params.get('weekly') === '1';
  const pickedMealId = z.uuid().safeParse(params.get('pick')).data;
  const pickedMeal = useQuery({
    queryKey: ['meal', pickedMealId],
    queryFn: ({ signal }) => getMeal(pickedMealId!, signal),
    enabled: !!pickedMealId,
    retry: false,
  });
  const recentDrafts = useQuery({
    queryKey: ['draft-meal-plans', user?.id],
    queryFn: ({ signal }) => getDraftPlans(signal),
    enabled: !!user && !!pickedMealId && !id,
    retry: false,
  });
  const seriesStart = z.iso.date().safeParse(params.get('start')).data;
  const seriesLength = periods.find(({ weeks }) => String(weeks) === params.get('period'))?.weeks;
  const seriesIds = z
    .array(z.uuid())
    .max(seriesLength ?? 0)
    .refine((ids) => new Set(ids).size === ids.length)
    .safeParse(params.get('weeks')?.split(',')).data;
  const weeks =
    seriesStart && seriesIds && id && seriesIds.includes(id)
      ? seriesIds
      : id && z.uuid().safeParse(id).success
        ? [id]
        : [];
  const activeWeek = id ? weeks.indexOf(id) : -1;
  const [weekStart, setWeekStart] = useState(
      () => seriesStart ?? (recurring ? firstSubscriptionMonday() : firstDeliveryDate()),
    ),
    [period, setPeriod] = useState(seriesLength ?? 1),
    [inputError, setInputError] = useState('');
  useEffect(() => {
    if (seriesStart && seriesLength) {
      setWeekStart(seriesStart);
      setPeriod(seriesLength);
    }
  }, [seriesStart, seriesLength]);
  const [dayIndex, setDayIndex] = useState(1);
  const [progress, setProgress] = useState(0);
  const inView = useRef(false);
  useEffect(() => {
    inView.current = true;
    return () => {
      inView.current = false;
    };
  }, []);
  const [localLocks, setLocalLocks] = useState<{ key: string; ids: string[] }>();
  const [swap, setSwap] = useState<{
    key: string;
    itemId: string;
    mealName: string;
    day: number;
    suggestedMeal?: Meal;
  }>();
  const client = useQueryClient();
  const validId = !!id && z.uuid().safeParse(id).success;
  const queryKey = ['meal-plan', user?.id, id];
  const weekQueries = useQueries({
    queries: weeks.map((weekId) => ({
      queryKey: ['meal-plan', user?.id, weekId],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const result = await getPlanBundle(weekId, signal);
        if (
          seriesStart &&
          seriesIds === weeks &&
          result.plan.weekStart.slice(0, 10) !== dateAfter(seriesStart, weeks.indexOf(weekId) * 7)
        )
          throw new Error('Plan dates do not match the selected period');
        return result;
      },
      enabled: !!user,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  const query = weekQueries[activeWeek];
  const storedPeriodKey = savedPeriodKey(user?.id);
  const periodSearch =
    seriesStart && seriesIds === weeks && query?.data
      ? new URLSearchParams({
          id: id!,
          start: seriesStart,
          period: String(seriesLength),
          weeks: weeks.join(','),
        }).toString()
      : undefined;
  useEffect(() => {
    if (periodSearch) sessionStorage.setItem(storedPeriodKey, periodSearch);
  }, [periodSearch, storedPeriodKey]);
  const savedPeriod = !id && sessionStorage.getItem(storedPeriodKey);
  const generate = useMutation({
    mutationFn: async ({
      start,
      count,
      existing,
    }: {
      start: string;
      count: number;
      existing: string[];
    }) => {
      const ids = [...existing];
      setProgress(ids.length);
      setDayIndex(1);
      for (let week = ids.length; week < count; week++) {
        const plan = await generateMealPlan(dateAfter(start, week * 7));
        if (!inView.current) return;
        ids.push(plan.id);
        setProgress(ids.length);
        setParams(
          {
            ...(count === 1
              ? { id: plan.id }
              : { id: ids[0]!, start, period: String(count), weeks: ids.join(',') }),
            ...(pickedMealId && { pick: pickedMealId }),
          },
          { replace: week > 0 },
        );
      }
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['saved-meal-plans', user?.id] }),
        client.invalidateQueries({ queryKey: ['draft-meal-plans', user?.id] }),
      ]);
    },
    onSuccess: () => {
      accept.reset();
    },
  });
  const accept = useMutation({
    mutationFn: acceptMealPlan,
    onSuccess: async (accepted) => {
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: ['saved-meal-plans', user?.id] }),
        client.invalidateQueries({ queryKey: ['draft-meal-plans', user?.id] }),
        client.invalidateQueries({ queryKey: ['current-meal-plan', user?.id] }),
      ]);
      if (inView.current && accepted.status === 'ACCEPTED') {
        navigate(`/checkout?mealPlanId=${accepted.id}`);
      }
    },
  });
  const bundle = query?.data,
    plan = bundle?.plan,
    targets = bundle?.explanation.targets;
  const editKey = `${plan?.id}:${plan?.editRevision}`;
  const editReady =
    plan?.status === 'DRAFT' &&
    plan.editRevision !== undefined &&
    plan.days.every((day) => day.items.every((item) => item.id));
  const lockedItemIds =
    localLocks?.key === editKey
      ? localLocks.ids
      : (plan?.days.flatMap((day) =>
          day.items.flatMap((item) => (item.isLocked && item.id ? [item.id] : [])),
        ) ?? []);
  const activeSwap = editReady && swap?.key === editKey ? swap : undefined;
  const edit = useMutation({
    mutationFn: (command: DraftCommand) => {
      if (!plan || plan.editRevision === undefined) throw new Error('No editable plan');
      if (command.type === 'swap')
        return swapDraftMeal(plan.id, command.itemId, {
          expectedRevision: plan.editRevision,
          mealId: command.mealId,
          lockedItemIds,
          expectedPreview: command.expectedPreview,
        });
      if (command.type === 'undo') return undoDraftEdit(plan.id, plan.editRevision);
      return reoptimizeDraft(plan.id, plan.editRevision, lockedItemIds, command.day);
    },
    onSuccess: (result) => {
      if (!result.plan) return;
      const plan = { ...result.plan, canUndo: result.canUndo };
      client.setQueryData<PlanBundle>(
        ['meal-plan', user?.id, plan.id],
        (previous) =>
          previous && {
            plan,
            explanation: {
              ...previous.explanation,
              days: result.comparison.after.days,
              totalCostPln: plan.totalCostPln,
              uniqueMeals: new Set(
                plan.days.flatMap((day) => day.items.map(({ mealId }) => mealId)),
              ).size,
            },
          },
      );
      setSwap(undefined);
    },
  });
  const pendingLocks =
    localLocks?.key === editKey &&
    plan?.days.some((day) =>
      day.items.some(
        (item) => item.id && lockedItemIds.includes(item.id) !== Boolean(item.isLocked),
      ),
    );
  const busy = generate.isPending || accept.isPending || edit.isPending;
  const requestedMeal = pickedMeal.data;
  return (
    <section className="admin-page plan-page">
      <header className="plan-page-header">
        <div>
          <h1>Twój jadłospis</h1>
          <p>Wybierz okres i przejrzyj posiłki dzień po dniu.</p>
        </div>
        <Link className="text-link" to="/meal-plan/saved">
          Zapisane jadłospisy
        </Link>
      </header>
      {!id && !pickedMealId && (
        <div className="order-panel mb-5">
          <h2>Jak chcesz zacząć?</h2>
          <p>Wygeneruj propozycję poniżej albo samodzielnie wybierz każde danie.</p>
          <Link
            className="text-link"
            to={recurring ? '/meal-plan/manual?weekly=1' : '/meal-plan/manual'}
          >
            Ułóż własny tydzień
          </Link>
        </div>
      )}
      {pickedMealId && (
        <section className="order-panel plan-meal-pick" aria-labelledby="picked-meal-heading">
          <h2 id="picked-meal-heading">{requestedMeal?.name ?? 'Wybrany posiłek'}</h2>
          {pickedMeal.isPending && <p role="status">Wczytuję posiłek…</p>}
          {pickedMeal.isError && (
            <p role="alert">
              Posiłek jest chwilowo niedostępny. Wróć do menu i wybierz inne danie.
            </p>
          )}
          {requestedMeal && (
            <p>
              {plan?.status === 'DRAFT'
                ? 'Wybierz dzień, a potem użyj przycisku podmiany przy posiłku z tej kategorii.'
                : 'Otwórz zapisany szkic lub wygeneruj jadłospis, aby wybrać dzień.'}
            </p>
          )}
          {requestedMeal && recentDrafts.data && recentDrafts.data.length > 0 && !id && (
            <ul className="plan-pick-drafts">
              {recentDrafts.data.map((draft) => (
                <li key={draft.id}>
                  <Link
                    className="text-link"
                    to={{
                      search: new URLSearchParams({ id: draft.id, pick: pickedMealId }).toString(),
                    }}
                  >
                    Szkic od {formatDate(draft.weekStart)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="text-link"
            onClick={() =>
              setParams((previous) => {
                const next = new URLSearchParams(previous);
                next.delete('pick');
                return next;
              })
            }
          >
            Zamknij wybór posiłku
          </button>
        </section>
      )}
      <details className="plan-setup" open={!id || generate.isPending || generate.isError}>
        <summary>{id ? 'Zaplanuj inny termin' : 'Zaproponuj mi jadłospis'}</summary>
        <form
          className="plan-generation order-panel"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = z.iso.date().safeParse(weekStart);
            if (!parsed.success || weekStart < firstDeliveryDate()) {
              setInputError(
                'Wybierz poprawną datę. Pierwsza dostawa musi być co najmniej za 48 godzin.',
              );
              return;
            }
            setInputError('');
            generate.mutate({ start: weekStart, count: period, existing: [] });
          }}
        >
          <fieldset className="plan-period" disabled={busy}>
            <legend>Na ile dni planujesz?</legend>
            <div>
              {periods.map(({ weeks, label, days }) => (
                <label key={weeks}>
                  <input
                    type="radio"
                    name="period"
                    checked={period === weeks}
                    onChange={() => setPeriod(weeks)}
                  />
                  <span>
                    {label}
                    <small>{days} dni</small>
                  </span>
                </label>
              ))}
            </div>
            {period > 1 && (
              <p className="input-hint mt-2">Każdy tydzień akceptujesz i zamawiasz osobno.</p>
            )}
          </fieldset>
          <div className="form-field">
            <label htmlFor="plan-start">Pierwszy dzień planu</label>
            <input
              id="plan-start"
              type="date"
              value={weekStart}
              min={firstDeliveryDate()}
              disabled={busy}
              onChange={(event) => setWeekStart(event.target.value)}
              aria-invalid={!!inputError}
              aria-describedby={inputError ? 'plan-start-error' : 'plan-dates-hint'}
            />
            <p className="input-hint" id="plan-dates-hint">
              Pierwsza dostawa wymaga co najmniej 48 godzin wyprzedzenia.
            </p>
            {inputError && (
              <p className="field-error" role="alert" id="plan-start-error">
                {inputError}
              </p>
            )}
          </div>
          <button type="submit" className="button primary" disabled={busy}>
            {generate.isPending ? 'Układam jadłospis…' : 'Generuj nowy plan'}
          </button>
        </form>
      </details>
      {generate.isPending && (
        <p className="order-panel" role="status">
          Dobieram i sprawdzam posiłki. Gotowe tygodnie: {progress}/{generate.variables?.count}.
        </p>
      )}
      {!generate.isPending &&
        seriesStart &&
        seriesLength &&
        weeks.length > 0 &&
        weeks.length < seriesLength && (
          <p className="order-panel plan-incomplete">
            Gotowe tygodnie: {weeks.length}/{seriesLength}. Możesz je przejrzeć albo dokończyć plan.{' '}
            <button
              className="button secondary"
              disabled={busy}
              type="button"
              onClick={() =>
                generate.mutate({ start: seriesStart, count: seriesLength, existing: weeks })
              }
            >
              Wygeneruj brakujące tygodnie
            </button>
          </p>
        )}
      {seriesStart && weeks.length > 1 && !generate.isPending && (
        <nav className="plan-week-picker" aria-label="Tygodnie jadłospisu">
          {weeks.map((weekId, index) => {
            const week = weekQueries[index]?.data?.plan;
            return (
              <Link
                key={weekId}
                to={{
                  search: new URLSearchParams({
                    ...Object.fromEntries(params),
                    id: weekId,
                  }).toString(),
                }}
                preventScrollReset
                aria-current={id === weekId ? 'page' : undefined}
                onClick={() => {
                  setDayIndex(1);
                  edit.reset();
                  accept.reset();
                }}
              >
                <strong>Tydzień {index + 1}</strong>
                <span>
                  {shortDate.format(new Date(dateAfter(seriesStart, index * 7)))} –{' '}
                  {shortDate.format(new Date(dateAfter(seriesStart, index * 7 + 6)))}
                </span>
                {week && <span>{pln(week.totalCostPln)}</span>}
              </Link>
            );
          })}
        </nav>
      )}
      {generate.isError && (
        <p className="error-message" role="alert">
          {planError(generate.error)}{' '}
          {axios.isAxiosError(generate.error) &&
          generate.error.response?.data?.error?.code === 'INSUFFICIENT_MEALS' ? (
            <Link className="text-link" to="/menu">
              Sprawdź menu
            </Link>
          ) : axios.isAxiosError(generate.error) &&
            ['BUDGET_TOO_LOW', 'NUTRITION_PROFILE_REQUIRED'].includes(
              generate.error.response?.data?.error?.code,
            ) ? (
            <Link className="text-link" to="/profile">
              Edytuj profil
            </Link>
          ) : null}
        </p>
      )}
      {id && !validId && (
        <p className="error-message" role="alert">
          Nieprawidłowy identyfikator planu w adresie strony.
        </p>
      )}
      {validId && query?.isPending && !generate.isPending && (
        <ListSkeleton label="Wczytuję plan i sprawdzam jego zgodność z regułami…" />
      )}
      {query?.isError && (
        <p className="error-message" role="alert">
          {planError(query.error)}{' '}
          <button className="text-link" onClick={() => void query.refetch()}>
            Ponów sprawdzenie planu
          </button>
        </p>
      )}
      {!id && !generate.isPending && (
        <p className="order-panel plan-empty">
          <Utensils size={22} aria-hidden="true" /> Zacznij od daty i wygeneruj jadłospis.
          Potrzebujesz{' '}
          <Link className="text-link" to="/profile">
            uzupełnionego profilu żywieniowego
          </Link>
          .
          {savedPeriod && (
            <Link className="button secondary" to={{ search: savedPeriod }}>
              Wróć do ostatniego okresu
            </Link>
          )}
        </p>
      )}
      {plan && bundle && targets && !query?.isError && !generate.isPending && (
        <>
          <div className="order-panel plan-summary">
            <h2>
              Twój tydzień: {formatDate(plan.weekStart)} -{' '}
              {formatDate(plan.days.find((day) => day.dayOfWeek === 7)!.date)}
            </h2>
            <dl className="plan-week-totals">
              <div>
                <dt>Koszt tygodnia</dt>
                <dd>
                  {pln(plan.totalCostPln)} / {pln(bundle.explanation.weeklyBudgetPln)}
                </dd>
              </div>
              <div>
                <dt>Średnio dziennie</dt>
                <dd>
                  {Math.round(plan.days.reduce((sum, day) => sum + day.calories, 0) / 7)} kcal
                </dd>
              </div>
              <div>
                <dt>Różnorodność</dt>
                <dd>{bundle.explanation.uniqueMeals} różnych posiłków</dd>
              </div>
            </dl>
            {plan.status === 'DRAFT' ? (
              <>
                <p>
                  Sprawdź koszt i posiłki. Przejście dalej zapisze akceptację tego tygodnia i
                  otworzy kasę.
                </p>
                <button
                  className="button primary"
                  disabled={busy || query?.isFetching}
                  onClick={() => accept.mutate(plan.id)}
                >
                  {accept.isPending ? 'Sprawdzam aktualność…' : 'Zamów ten tydzień'}
                </button>
              </>
            ) : plan.status === 'ACCEPTED' ? (
              <>
                <p role="status">
                  Plan zaakceptowany. Daty i posiłki są gotowe do podsumowania zamówienia.
                </p>
                <Link className="button primary" to={`/checkout?mealPlanId=${plan.id}`}>
                  Zamów ten tydzień
                </Link>
              </>
            ) : (
              <p>
                {plan.status === 'ORDERED' ? (
                  <>
                    Ten tydzień jest już zamówiony.{' '}
                    <Link className="text-link" to="/deliveries">
                      Sprawdź terminy dostaw
                    </Link>
                    .
                  </>
                ) : (
                  'Ten plan został zarchiwizowany. Wygeneruj nowy jadłospis.'
                )}
              </p>
            )}
            {accept.isError && (
              <p className="error-message" role="alert">
                {planError(accept.error)}
              </p>
            )}
          </div>
          <p>
            <Link
              className="text-link"
              to={{
                search: new URLSearchParams({
                  ...Object.fromEntries(params),
                  advisorPlan: plan.id,
                }).toString(),
              }}
            >
              Omów ten jadłospis z doradcą AI
            </Link>
          </p>
          {editReady && (
            <div className="plan-edit-toolbar">
              {pendingLocks && (
                <p className="input-hint">Blokady zapiszą się przy przeliczeniu lub podmianie.</p>
              )}
              {plan.canUndo && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => edit.mutate({ type: 'undo' })}
                >
                  Cofnij ostatnią zmianę
                </button>
              )}
              {edit.isError && !activeSwap && (
                <p role="alert" className="error-message">
                  {editError(edit.error)}{' '}
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => {
                      edit.reset();
                      void query?.refetch();
                    }}
                  >
                    Odśwież szkic
                  </button>
                </p>
              )}
            </div>
          )}
          {activeSwap && (
            <MealSwapDialog
              key={activeSwap.itemId}
              planId={plan.id}
              userId={user?.id}
              itemId={activeSwap.itemId}
              mealName={activeSwap.mealName}
              day={activeSwap.day}
              expectedRevision={plan.editRevision!}
              lockedItemIds={lockedItemIds}
              suggestedMeal={activeSwap.suggestedMeal}
              busy={edit.isPending}
              saveError={edit.isError ? editError(edit.error) : ''}
              resetSaveError={edit.reset}
              close={() => {
                setSwap(undefined);
                edit.reset();
              }}
              save={(mealId, expectedPreview) =>
                edit.mutate({
                  type: 'swap',
                  itemId: activeSwap.itemId,
                  mealId,
                  expectedPreview,
                })
              }
            />
          )}
          <nav className="plan-day-picker" aria-label="Dni tygodnia">
            <CalendarDays size={20} aria-hidden="true" />
            {[...plan.days]
              .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
              .map((day) => (
                <button
                  key={day.dayOfWeek}
                  type="button"
                  aria-pressed={dayIndex === day.dayOfWeek}
                  onClick={() => setDayIndex(day.dayOfWeek)}
                >
                  <span>{shortDay.format(new Date(day.date))}</span>
                  <strong>{shortDate.format(new Date(day.date))}</strong>
                </button>
              ))}
          </nav>
          <div className="plan-week" role="region" aria-label="Posiłki na wybrany dzień">
            {[...plan.days]
              .filter((day) => day.dayOfWeek === dayIndex)
              .map((day) => (
                <article className="plan-day order-panel" key={day.dayOfWeek}>
                  <div>
                    <h2>{formatDate(day.date)}</h2>
                    <div className="day-targets">
                      <TargetBar
                        label="Kalorie"
                        actual={day.calories}
                        target={targets.calories}
                        unit="kcal"
                      />
                      <TargetBar
                        label="Białko"
                        actual={day.proteinG}
                        target={targets.proteinG}
                        unit="g"
                      />
                      <TargetBar
                        label="Węglowodany"
                        actual={day.carbsG}
                        target={targets.carbsG}
                        unit="g"
                      />
                      <TargetBar
                        label="Tłuszcze"
                        actual={day.fatG}
                        target={targets.fatG}
                        unit="g"
                      />
                    </div>
                    <details className="input-hint">
                      <summary>Jak czytać paski?</summary>
                      <p>
                        Zielony oznacza do 10% odchylenia od celu, bursztynowy do 20%, czerwony
                        powyżej 20%.
                      </p>
                    </details>
                    <p className="plan-day-price">
                      Koszt dnia:{' '}
                      {pln(
                        bundle.explanation.days.find((entry) => entry.day === day.dayOfWeek)!
                          .costPln,
                      )}
                    </p>
                    {editReady && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={busy}
                        aria-label={`Przelicz dzień ${day.dayOfWeek}`}
                        onClick={() => edit.mutate({ type: 'reoptimize', day: day.dayOfWeek })}
                      >
                        Przelicz dzień
                      </button>
                    )}
                  </div>
                  <ol className="plan-meal-list">
                    {orderMealSlots.map((slot) => {
                      const item = day.items.find((item) => item.slot === slot)!;
                      const locked = item.id !== undefined && lockedItemIds.includes(item.id);
                      const suggestedMeal =
                        requestedMeal?.category === slot && requestedMeal.id !== item.mealId
                          ? requestedMeal
                          : undefined;
                      return (
                        <li key={slot}>
                          <span className="eyebrow">{categoryLabels[slot]}</span>
                          <h3>{item.mealName}</h3>
                          <p>
                            {item.calories} kcal · B {item.proteinG} g · W {item.carbsG} g · T{' '}
                            {item.fatG} g
                          </p>
                          <strong>{pln(item.pricePln)}</strong>
                          {editReady && item.id && (
                            <div className="plan-meal-actions">
                              <button
                                type="button"
                                className="button secondary"
                                disabled={busy}
                                aria-label={`Blokada pozycji ${item.mealName}`}
                                aria-pressed={locked}
                                onClick={() =>
                                  setLocalLocks({
                                    key: editKey,
                                    ids: locked
                                      ? lockedItemIds.filter((id) => id !== item.id)
                                      : [...lockedItemIds, item.id!],
                                  })
                                }
                              >
                                {locked ? (
                                  <Lock size={16} aria-hidden="true" />
                                ) : (
                                  <LockOpen size={16} aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                className="button secondary"
                                disabled={busy || locked}
                                aria-label={suggestedMeal ? undefined : `Podmień ${item.mealName}`}
                                onClick={() => {
                                  edit.reset();
                                  setSwap({
                                    key: editKey,
                                    itemId: item.id!,
                                    mealName: item.mealName,
                                    day: day.dayOfWeek,
                                    suggestedMeal,
                                  });
                                }}
                              >
                                {suggestedMeal ? `Podmień na ${suggestedMeal.name}` : 'Podmień'}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </article>
              ))}
          </div>
        </>
      )}
    </section>
  );
}
