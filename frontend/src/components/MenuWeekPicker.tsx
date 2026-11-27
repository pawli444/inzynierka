import { useState } from 'react';
import { Link } from 'react-router-dom';
import { categoryLabels, pln, type Meal } from '../api/meals';
import { weekDraftDay, type WeekDraft } from '../lib/week-draft';
import { ModalDialog } from './ModalDialog';
import { MealMacros } from './MealMacros';

export function MenuWeekPicker({
  meal,
  draft,
  pending,
  failed,
  close,
  add,
}: {
  meal?: Meal;
  draft: WeekDraft;
  pending: boolean;
  failed: boolean;
  close: () => void;
  add: (meal: Meal, day: number) => void;
}) {
  const [day, setDay] = useState<number | null>(null);
  const current = day !== null && meal ? draft.days[day]?.[meal.category] : undefined;
  return (
    <ModalDialog close={close} titleId="menu-week-pick">
      <h2 id="menu-week-pick">Dodaj do tygodnia</h2>
      {pending && <p role="status">Wczytuję danie…</p>}
      {failed && <p role="alert">Danie jest niedostępne. Wybierz inne z menu.</p>}
      {meal && !failed && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (day !== null) add(meal, day);
          }}
        >
          <p>
            <strong>{meal.name}</strong> · {categoryLabels[meal.category]} · {pln(meal.pricePln)}
          </p>
          <MealMacros meal={meal} />
          <label className="form-field mt-4">
            Dzień dostawy
            <select
              required
              value={day ?? ''}
              onChange={(event) => {
                setDay(event.target.value === '' ? null : Number(event.target.value));
              }}
            >
              <option value="">Wybierz dzień</option>
              {draft.days.map((slots, index) => (
                <option value={index} key={index}>
                  {weekDraftDay(draft.start, index)}
                  {slots[meal.category] ? ' · danie już wybrane' : ''}
                </option>
              ))}
            </select>
          </label>
          {current && <p className="notice">To danie zastąpi {current.name}.</p>}
          <div className="form-actions">
            <button className="button secondary" type="button" onClick={close}>
              Wróć
            </button>
            <button className="button primary" type="submit" disabled={day === null}>
              {current ? 'Zastąp danie' : 'Dodaj do tygodnia'}
            </button>
          </div>
          <Link className="text-link mt-3 inline-block" to={`/meal-plan?pick=${meal.id}`}>
            Wybierz zapisany szkic
          </Link>
        </form>
      )}
      {(pending || failed) && (
        <button type="button" className="button secondary" onClick={close}>
          Zamknij
        </button>
      )}
    </ModalDialog>
  );
}
