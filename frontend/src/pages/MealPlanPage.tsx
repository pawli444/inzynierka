import { ListSkeleton } from '../components/ListSkeleton';
import { useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { MealSwapDialog } from '../components/MealSwapDialog';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { z } from 'zod';
import { orderMealSlots } from '@nutriplan/contracts';
import {
  getPlanBundle,
  generateMealPlan,
  acceptMealPlan,
  firstDeliveryDate,
  swapDraftMeal,
  reoptimizeDraft,
  undoDraftEdit,
  type PlanBundle,
} from '../api/meal-plans';
import { categoryLabels, pln } from '../api/meals';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { apiError } from '../api/http';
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
  if (axios.isAxiosError(error)) {
    const code = error.response?.data?.error?.code;
    if (code === 'NUTRITION_PROFILE_REQUIRED')
      return 'Najpierw uzupełnij profil żywieniowy, abyśmy mogli dobrać posiłki do Twoich potrzeb.';
    if (error.response?.status === 422)
      return 'Nie udało się dobrać posiłków spełniających wszystkie warunki. Spróbuj zwiększyć budżet lub zmienić preferencje. Zachowaj wykluczenia wynikające z alergii.';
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
  const [params, setParams] = useSearchParams(),
    id = params.get('id');
  const [weekStart, setWeekStart] = useState(firstDeliveryDate),
    [inputError, setInputError] = useState('');
  const [localLocks, setLocalLocks] = useState<{ key: string; ids: string[] }>();
  const [swap, setSwap] = useState<{
    key: string;
    itemId: string;
    mealName: string;
    day: number;
  }>();
  const client = useQueryClient();
  const validId = !!id && z.uuid().safeParse(id).success;
  const queryKey = ['meal-plan', user?.id, id];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getPlanBundle(id!, signal),
    enabled: validId && !!user,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const generate = useMutation({
    mutationFn: generateMealPlan,
    onSuccess: (plan) => {
      setParams({ id: plan.id });
      accept.reset();
    },
  });
  const accept = useMutation({
    mutationFn: acceptMealPlan,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey });
    },
  });
  const bundle = query.data,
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
  return (
    <section className="admin-page">
      <span className="eyebrow">Siedem dni, jeden plan</span>
      <h1>Twój jadłospis</h1>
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
          generate.mutate(weekStart);
        }}
      >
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
            Wygenerujemy 7 kolejnych dni po 5 posiłków. Pierwsza dostawa wymaga co najmniej 48
            godzin wyprzedzenia. Zmiana tygodnia po akceptacji wymaga nowego planu.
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
      {generate.isPending && (
        <p className="order-panel" role="status">
          Dobieram i sprawdzam posiłki. To może potrwać kilka sekund…
        </p>
      )}
      {generate.isError && (
        <p className="error-message" role="alert">
          {planError(generate.error)}{' '}
          <Link className="text-link" to="/profile">
            Edytuj profil
          </Link>
        </p>
      )}
      {id && !validId && (
        <p className="error-message" role="alert">
          Nieprawidłowy identyfikator planu w adresie strony.
        </p>
      )}
      {validId && query.isPending && (
        <ListSkeleton label="Wczytuję plan i sprawdzam jego zgodność z regułami…" />
      )}
      {query.isError && (
        <p className="error-message" role="alert">
          {planError(query.error)}{' '}
          <button className="text-link" onClick={() => void query.refetch()}>
            Ponów sprawdzenie planu
          </button>
        </p>
      )}
      {!id && !generate.isPending && (
        <p className="order-panel">
          Zacznij od daty i wygeneruj swój tydzień. Potrzebujesz{' '}
          <Link className="text-link" to="/profile">
            uzupełnionego profilu żywieniowego
          </Link>
          .
        </p>
      )}
      {plan && bundle && targets && !query.isError && !generate.isPending && (
        <>
          <div className="order-panel plan-summary">
            <h2>
              Twój tydzień: {formatDate(plan.weekStart)} —{' '}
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
            <p className="input-hint">
              Paski porównują ilości z celem: zielony do 10% odchylenia, bursztynowy do 20%,
              czerwony powyżej 20%. To podgląd odchylenia; dopuszczalność całego planu sprawdza
              serwer.
            </p>
            {plan.status === 'DRAFT' ? (
              <>
                <p>
                  Plan spełnia sprawdzone reguły. Przejrzyj posiłki i zaakceptuj jadłospis przed
                  zamówieniem.
                </p>
                <button
                  className="button primary"
                  disabled={busy || query.isFetching || generate.isError}
                  onClick={() => accept.mutate(plan.id)}
                >
                  {accept.isPending ? 'Potwierdzam aktualność planu…' : 'Akceptuję jadłospis'}
                </button>
              </>
            ) : plan.status === 'ACCEPTED' ? (
              <>
                <p role="status">
                  Plan zaakceptowany. Daty i posiłki są gotowe do podsumowania zamówienia.
                </p>
                <Link className="button primary" to={`/checkout?mealPlanId=${plan.id}`}>
                  Przejdź do zamówienia
                </Link>
              </>
            ) : (
              <p>
                {plan.status === 'ORDERED'
                  ? 'Ten plan jest już powiązany z zamówieniem. Nowy zakup wymaga nowego planu.'
                  : 'Ten plan został zarchiwizowany. Wygeneruj nowy jadłospis.'}
              </p>
            )}
            {accept.isError && (
              <p className="error-message" role="alert">
                {planError(accept.error)}
              </p>
            )}
          </div>
          <p>
            <Link className="text-link" to={`/advisor?mealPlanId=${plan.id}`}>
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
                      void query.refetch();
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
          <div
            className="plan-week"
            role="region"
            tabIndex={0}
            aria-label="Jadłospis na siedem dni"
          >
            {[...plan.days]
              .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
              .map((day) => (
                <article className="plan-day order-panel" key={day.dayOfWeek}>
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
                    <TargetBar label="Tłuszcze" actual={day.fatG} target={targets.fatG} unit="g" />
                  </div>
                  <p className="plan-day-price">
                    Koszt dnia:{' '}
                    {pln(
                      bundle.explanation.days.find((entry) => entry.day === day.dayOfWeek)!.costPln,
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
                  <ol className="plan-meal-list">
                    {orderMealSlots.map((slot) => {
                      const item = day.items.find((item) => item.slot === slot)!;
                      const locked = item.id !== undefined && lockedItemIds.includes(item.id);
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
                                aria-label={`Podmień ${item.mealName}`}
                                onClick={() => {
                                  edit.reset();
                                  setSwap({
                                    key: editKey,
                                    itemId: item.id!,
                                    mealName: item.mealName,
                                    day: day.dayOfWeek,
                                  });
                                }}
                              >
                                Podmień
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
