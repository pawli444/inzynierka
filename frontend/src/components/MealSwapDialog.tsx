import { useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  getMealAlternatives,
  swapDraftMeal,
  type MealAlternative,
  type PlanEdit,
} from '../api/meal-plans';
import { categoryLabels, pln } from '../api/meals';
import { apiError } from '../api/http';
import { ModalDialog } from './ModalDialog';
import { MealMacros } from './MealMacros';

export function MealSwapDialog({
  planId,
  itemId,
  mealName,
  day,
  userId,
  expectedRevision,
  lockedItemIds,
  close,
  save,
  busy,
  saveError,
  resetSaveError,
  suggestedMeal,
}: {
  planId: string;
  itemId: string;
  mealName: string;
  day: number;
  userId?: string;
  expectedRevision: number;
  lockedItemIds: string[];
  close: () => void;
  busy: boolean;
  save: (mealId: string, expectedPreview: string) => void;
  saveError: string;
  resetSaveError: () => void;
  suggestedMeal?: MealAlternative;
}) {
  const [mealId, setMealId] = useState(suggestedMeal?.id ?? '');
  const alternatives = useQuery({
    queryKey: ['meal-alternatives', userId, planId, itemId, expectedRevision],
    queryFn: ({ signal }) => getMealAlternatives(planId, itemId, signal),
    retry: false,
  });
  const preview = useMutation({
    mutationFn: (choice: string) =>
      swapDraftMeal(planId, itemId, {
        expectedRevision,
        lockedItemIds,
        mealId: choice,
        preview: true,
      }),
  });
  const working = busy || preview.isPending;
  const choices = suggestedMeal
    ? [suggestedMeal, ...(alternatives.data ?? []).filter((meal) => meal.id !== suggestedMeal.id)]
    : (alternatives.data ?? []);
  const fingerprint = preview.data?.previewFingerprint;
  const chosen = choices.find((meal) => meal.id === mealId);
  return (
    <ModalDialog titleId="swap-title" close={close} busy={working}>
      <button className="button secondary" type="button" onClick={close} disabled={working}>
        Zamknij
      </button>
      <h2 id="swap-title">Podmień {mealName}</h2>
      {alternatives.isPending && <p role="status">Wczytuję alternatywy…</p>}
      {alternatives.isError && (
        <p className="error-message" role="alert">
          {apiError(alternatives.error)}
        </p>
      )}
      {alternatives.isSuccess && choices.length === 0 && (
        <p>Brak dostępnych alternatyw dla tego posiłku.</p>
      )}
      {choices.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            resetSaveError();
            if (mealId) preview.mutate(mealId);
          }}
        >
          <div className="form-field">
            <label htmlFor="replacement-meal">Alternatywa według dopasowania</label>
            <select
              id="replacement-meal"
              value={mealId}
              disabled={working}
              onChange={(event) => {
                setMealId(event.target.value);
                preview.reset();
              }}
            >
              <option value="">Wybierz posiłek</option>
              {choices.map((meal) => (
                <option key={meal.id} value={meal.id}>
                  {meal.name} · {pln(meal.pricePln)}
                </option>
              ))}
            </select>
          </div>
          {chosen && <MealMacros meal={chosen} />}
          <button className="button secondary" type="submit" disabled={!mealId || working}>
            {preview.isPending ? 'Sprawdzam…' : 'Pokaż wpływ zmiany'}
          </button>
        </form>
      )}
      {preview.isError && (
        <p className="error-message" role="alert">
          {axios.isAxiosError(preview.error) && preview.error.response?.status === 422
            ? 'Wybrane danie w tym dniu nie mieści się w regułach jadłospisu. Wybierz inny dzień lub posiłek.'
            : apiError(preview.error)}
        </p>
      )}
      {saveError && (
        <p className="error-message" role="alert">
          {saveError}
        </p>
      )}
      {preview.data && fingerprint && (
        <>
          <SwapImpact edit={preview.data} day={day} />
          <button
            className="button primary"
            type="button"
            disabled={working}
            onClick={() => save(mealId, fingerprint)}
          >
            {busy ? 'Zapisuję…' : 'Zastosuj podmianę'}
          </button>
        </>
      )}
    </ModalDialog>
  );
}

function SwapImpact({ edit, day }: { edit: PlanEdit; day: number }) {
  const { before, after } = edit.comparison;
  const previous = before.days.find((value) => value.day === day);
  const next = after.days.find((value) => value.day === day);
  if (!previous || !next) return null;
  const format = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 });
  const rows = [
    ['Kalorie', `${format.format(previous.calories)} kcal`, `${format.format(next.calories)} kcal`],
    ['Białko', `${format.format(previous.proteinG)} g`, `${format.format(next.proteinG)} g`],
    ['Węglowodany', `${format.format(previous.carbsG)} g`, `${format.format(next.carbsG)} g`],
    ['Tłuszcze', `${format.format(previous.fatG)} g`, `${format.format(next.fatG)} g`],
    ['Koszt dnia', pln(previous.costPln), pln(next.costPln)],
    ['Koszt tygodnia', pln(before.totalCostPln), pln(after.totalCostPln)],
  ];
  return (
    <section className="plan-swap-impact" aria-label="Wpływ zmiany jadłospisu">
      <table>
        <caption>Podsumowanie zmiany</caption>
        <thead>
          <tr>
            <th scope="col">Miara</th>
            <th scope="col">Przed</th>
            <th scope="col">Po</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, from, to]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{from}</td>
              <td>{to}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit.changes.length > 0 && (
        <ul>
          {edit.changes.map((entry) => (
            <li key={entry.slot}>
              {categoryLabels[entry.slot]} · {entry.from} → {entry.to}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
