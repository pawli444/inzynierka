import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { calculateNutrition, type ActivityLevel } from '@nutriplan/contracts';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { api } from '../api/http';
import { profileInputSchema } from '../api/profile';
import { usePageTitle } from '../hooks/use-page-title';

const calculatorInput = profileInputSchema
  .pick({ sex: true, heightCm: true, weightKg: true, activityLevel: true })
  .extend({ age: z.number().int().min(18).max(120) });

const configuration = z.object({
  data: z.object({ bmrFormula: z.enum(['MIFFLIN_ST_JEOR', 'HARRIS_BENEDICT']) }),
});

const activities: Record<ActivityLevel, string> = {
  SEDENTARY: 'Siedzący tryb życia, bez treningów',
  LIGHT: 'Lekka aktywność, 1–3 treningi w tygodniu',
  MODERATE: 'Umiarkowana aktywność, 3–5 treningów w tygodniu',
  ACTIVE: 'Duża aktywność, 6–7 treningów w tygodniu',
  VERY_ACTIVE: 'Bardzo duża aktywność lub ciężka praca fizyczna',
};
const numberFormat = new Intl.NumberFormat('pl-PL');

export default function CalorieCalculatorPage() {
  usePageTitle(
    'Kalkulator kalorii 18+',
    'Oszacuj dzienny wydatek energii w kalkulatorze NutriPlan dla dorosłych, bez zakładania konta.',
  );
  const [result, setResult] = useState<ReturnType<typeof calculateNutrition>>();
  const [invalid, setInvalid] = useState(false);
  const {
    data: formula,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['public-nutrition-config'],
    queryFn: async ({ signal }) =>
      configuration.parse((await api.get('/users/nutrition-config', { signal })).data).data
        .bmrFormula,
    staleTime: 0,
    retry: false,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!formula || isError) return;
    const form = new FormData(event.currentTarget);
    const input = calculatorInput.safeParse({
      sex: form.get('sex'),
      age: Number(form.get('age')),
      heightCm: Number(form.get('heightCm')),
      weightKg: Number(form.get('weightKg')),
      activityLevel: form.get('activityLevel'),
    });
    setInvalid(!input.success);
    setResult(
      input.success
        ? calculateNutrition({ ...input.data, goal: 'MAINTENANCE' }, formula)
        : undefined,
    );
  }

  return (
    <section className="reading-page !py-6 md:!py-10">
      <h1>Kalkulator kalorii 18+</h1>
      <p className="notice" id="calculator-notice">
        Kalkulator jest przeznaczony dla osób w wieku 18–120 lat. Wynik jest szacunkiem i nie
        zastępuje indywidualnej porady lekarza lub dietetyka. Dane z formularza pozostają w
        przeglądarce i nie są zapisywane.
      </p>
      <form
        className="space-y-5"
        aria-describedby="calculator-notice"
        onSubmit={submit}
        onChange={() => {
          setResult(undefined);
          setInvalid(false);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="calculator-field">
            <span>Wiek w latach</span>
            <input name="age" type="number" min={18} max={120} step={1} required />
          </label>
          <label className="calculator-field">
            <span>Płeć używana we wzorze</span>
            <select name="sex" defaultValue="" required>
              <option value="" disabled>
                Wybierz
              </option>
              <option value="FEMALE">Kobieta</option>
              <option value="MALE">Mężczyzna</option>
            </select>
          </label>
          <label className="calculator-field">
            <span>Wzrost w cm</span>
            <input name="heightCm" type="number" min={100} max={250} step={1} required />
          </label>
          <label className="calculator-field">
            <span>Masa ciała w kg</span>
            <input name="weightKg" type="number" min={30} max={300} step="any" required />
          </label>
          <label className="calculator-field sm:col-span-2">
            <span>Poziom aktywności</span>
            <select name="activityLevel" defaultValue="" required>
              <option value="" disabled>
                Wybierz
              </option>
              {Object.entries(activities).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {isError && (
          <div className="notice">
            <p role="alert">Nie udało się pobrać aktualnej konfiguracji kalkulatora.</p>
            <button className="text-link" type="button" onClick={() => void refetch()}>
              Spróbuj ponownie
            </button>
          </div>
        )}
        {invalid && (
          <p role="alert" className="field-error">
            Sprawdź dane i zakresy w formularzu.
          </p>
        )}
        <button
          className="button primary"
          type="submit"
          disabled={!formula || isError || isFetching}
        >
          {isFetching ? 'Ładowanie kalkulatora…' : 'Oblicz wydatek energii'}
        </button>
      </form>
      <div aria-live="polite" aria-atomic="true">
        {result && (
          <section className="notice">
            <h2 className="mb-2 text-xl font-semibold">Szacunkowy wydatek energii</h2>
            <p>
              <strong>{numberFormat.format(result.tdee)} kcal dziennie</strong> przy podanym
              poziomie aktywności.
            </p>
            <p>
              Podstawowa przemiana materii (BMR) wynosi {numberFormat.format(result.bmr)} kcal
              dziennie.
            </p>
          </section>
        )}
      </div>
      <p className="mt-8">
        <Link to="/how-it-works" className="text-link">
          Sprawdź, jak działa NutriPlan
        </Link>
      </p>
    </section>
  );
}
