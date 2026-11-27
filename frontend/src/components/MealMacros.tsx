import type { Meal } from '../api/meals';

const format = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 });

export function MealMacros({
  meal,
}: {
  meal: Pick<Meal, 'calories' | 'proteinG' | 'carbsG' | 'fatG'>;
}) {
  const entries = [
    ['Energia', meal.calories, 'kcal'],
    ['Białko', meal.proteinG, 'g'],
    ['Węglowodany', meal.carbsG, 'g'],
    ['Tłuszcze', meal.fatG, 'g'],
  ] as const;
  return (
    <dl className="meal-macros" aria-label="Wartości odżywcze porcji">
      {entries.map(([label, amount, unit]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {format.format(amount)} {unit}
          </dd>
        </div>
      ))}
    </dl>
  );
}
