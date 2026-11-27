import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import axios from 'axios';
import { PieChart, Pie, Cell } from 'recharts';
import { ShieldAlert } from 'lucide-react';
import {
  ALLERGENS,
  DIET_TYPES,
  ageOn,
  calculateNutrition,
  type BmrFormula,
} from '@nutriplan/contracts';
import {
  profileInputSchema,
  getProfile,
  getProfileConfig,
  saveProfile,
  saveRestrictions,
  type ProfileInput,
  type NutritionProfile,
} from '../api/profile';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const activities = {
  SEDENTARY: 'Głównie siedzę, bez treningów',
  LIGHT: 'Lekka aktywność, 1–3 treningi w tygodniu',
  MODERATE: 'Umiarkowana aktywność, 3–5 treningów w tygodniu',
  ACTIVE: 'Duża aktywność, 6–7 treningów w tygodniu',
  VERY_ACTIVE: 'Bardzo duża aktywność lub ciężka praca fizyczna',
};
const goals = {
  WEIGHT_LOSS: 'Redukcja masy ciała',
  MAINTENANCE: 'Utrzymanie masy ciała',
  MUSCLE_GAIN: 'Budowanie masy mięśniowej',
};
const allergens = {
  GLUTEN: 'Gluten',
  CRUSTACEANS: 'Skorupiaki',
  EGGS: 'Jaja',
  FISH: 'Ryby',
  PEANUTS: 'Orzeszki ziemne',
  SOY: 'Soja',
  MILK: 'Mleko',
  NUTS: 'Orzechy',
  CELERY: 'Seler',
  MUSTARD: 'Gorczyca',
  SESAME: 'Sezam',
  SULPHITES: 'Siarczyny',
  LUPIN: 'Łubin',
  MOLLUSCS: 'Mięczaki',
};
const diets = {
  VEGETARIAN: 'Wegetariańska',
  VEGAN: 'Wegańska',
  GLUTEN_FREE: 'Bez glutenu',
  LACTOSE_FREE: 'Bez laktozy',
  KETO: 'Ketogeniczna',
};
const steps = ['Dane podstawowe', 'Aktywność', 'Cel i budżet', 'Restrykcje'];
const stepFields: (keyof ProfileInput)[][] = [
  ['sex', 'birthDate', 'heightCm', 'weightKg'],
  ['activityLevel'],
  ['goal', 'budget'],
  ['allergens', 'diets'],
];
function initialValues(profile: NutritionProfile | null): ProfileInput {
  return profile
    ? {
        sex: profile.sex,
        birthDate: profile.birthDate.slice(0, 10),
        heightCm: profile.heightCm,
        weightKg: profile.weightKg,
        activityLevel: profile.activityLevel,
        goal: profile.goal,
        budget: profile.weeklyBudgetPln / 100,
        allergens: profile.restrictions
          .filter(
            (r) =>
              r.type === 'ALLERGEN' && ALLERGENS.includes(r.value as (typeof ALLERGENS)[number]),
          )
          .map((r) => r.value as (typeof ALLERGENS)[number]),
        diets: profile.restrictions
          .filter(
            (r) =>
              r.type === 'DIET_TYPE' && DIET_TYPES.includes(r.value as (typeof DIET_TYPES)[number]),
          )
          .map((r) => r.value as (typeof DIET_TYPES)[number]),
      }
    : {
        sex: 'FEMALE',
        birthDate: '',
        heightCm: 170,
        weightKg: 70,
        activityLevel: 'SEDENTARY',
        goal: 'MAINTENANCE',
        budget: 700,
        allergens: [],
        diets: [],
      };
}

function ProfileEditor({
  initial,
  formula,
  userId,
}: {
  initial: NutritionProfile | null;
  formula: BmrFormula;
  userId: string;
}) {
  const [step, setStep] = useState(0),
    [persisted, setPersisted] = useState(initial);
  const [message, setMessage] = useState(''),
    [failure, setFailure] = useState('');
  const client = useQueryClient();
  const {
    register,
    watch,
    trigger,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ProfileInput>({
    resolver: zodResolver(profileInputSchema),
    defaultValues: initialValues(initial),
    mode: 'onTouched',
  });
  const values = watch();
  let targets: ReturnType<typeof calculateNutrition> | undefined;
  try {
    targets = calculateNutrition({ ...values, age: ageOn(new Date(values.birthDate)) }, formula);
  } catch {
    /* Incomplete inputs have no calorie preview. */
  }
  const fieldError = (name: keyof ProfileInput) =>
    errors[name] && (
      <p className="field-error" id={`${name}-error`} role="alert">
        {errors[name]?.message}
      </p>
    );
  const inputProps = (name: keyof ProfileInput) => ({
    'aria-invalid': !!errors[name],
    'aria-describedby': errors[name] ? `${name}-error` : undefined,
  });
  const next = async () => {
    if (await trigger(stepFields[step], { shouldFocus: true }))
      setStep((value) => Math.min(value + 1, 3));
  };
  const save = handleSubmit(
    async (input) => {
      setFailure('');
      setMessage('');
      let profileSaved = false;
      try {
        const profile = await saveProfile(input, !!persisted);
        // Remember the first successful write even if restrictions fail, so retry uses PATCH.
        setPersisted(profile);
        profileSaved = true;
        const complete = await saveRestrictions(input, initial?.restrictions ?? []);
        setPersisted(complete);
        setMessage('Zapisano profil i restrykcje. Cele zostały potwierdzone przez serwer.');
        client.setQueryData(['nutrition-profile', userId], {
          profile: complete,
          config: { bmrFormula: formula },
        });
      } catch (error) {
        const details: unknown = axios.isAxiosError(error)
          ? error.response?.data?.error?.details
          : undefined;
        let errorStep: number | undefined;
        if (Array.isArray(details))
          for (const detail of details) {
            const field = detail?.field === 'weeklyBudgetPln' ? 'budget' : detail?.field;
            if (
              typeof field === 'string' &&
              stepFields.flat().includes(field as keyof ProfileInput)
            ) {
              setError(field as keyof ProfileInput, { message: 'Sprawdź wartość tego pola.' });
              errorStep = Math.min(
                errorStep ?? 3,
                stepFields.findIndex((fields) => fields.includes(field as keyof ProfileInput)),
              );
            }
          }
        if (errorStep !== undefined) setStep(errorStep);
        setFailure(
          (profileSaved
            ? 'Dane podstawowe zapisano, ale restrykcje nie zostały potwierdzone. Ponów zapis. '
            : '') + apiError(error, 'Nie udało się zapisać profilu. Sprawdź zaznaczone pola.'),
        );
      }
    },
    (invalid) => {
      const first = stepFields.findIndex((fields) => fields.some((field) => invalid[field]));
      if (first >= 0) setStep(first);
    },
  );
  const macroData = targets
    ? [
        {
          name: 'Białko',
          grams: targets.targetProteinG,
          kcal: targets.targetProteinG * 4,
          color: '#315e48',
        },
        {
          name: 'Węglowodany',
          grams: targets.targetCarbsG,
          kcal: targets.targetCarbsG * 4,
          color: '#bbcf86',
        },
        {
          name: 'Tłuszcze',
          grams: targets.targetFatG,
          kcal: targets.targetFatG * 9,
          color: '#d79d55',
        },
      ]
    : [];
  return (
    <div className="profile-workspace">
      <form
        className="order-panel profile-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (step < 3) void next();
          else void save();
        }}
      >
        <p className="eyebrow">Krok {step + 1} z 4</p>
        <progress aria-label="Postęp kreatora" value={step + 1} max={4} />
        <h2 tabIndex={-1}>{steps[step]}</h2>
        <fieldset disabled={isSubmitting}>
          {step === 0 && (
            <>
              <div className="form-field">
                <label htmlFor="sex">Płeć do obliczeń</label>
                <select id="sex" {...register('sex')} {...inputProps('sex')}>
                  <option value="FEMALE">Kobieta</option>
                  <option value="MALE">Mężczyzna</option>
                </select>
                {fieldError('sex')}
              </div>
              <div className="form-field">
                <label htmlFor="birthDate">Data urodzenia</label>
                <input
                  id="birthDate"
                  type="date"
                  {...register('birthDate')}
                  {...inputProps('birthDate')}
                />
                {fieldError('birthDate')}
                <p className="input-hint">Kreator jest przeznaczony dla osób pełnoletnich (18+).</p>
              </div>
              <div className="form-row">
                {(
                  [
                    { name: 'heightCm', label: 'Wzrost (cm)', min: 100, max: 250, step: 1 },
                    { name: 'weightKg', label: 'Waga (kg)', min: 30, max: 300, step: 0.1 },
                  ] as const
                ).map((field) => (
                  <div className="form-field" key={field.name}>
                    <label htmlFor={field.name}>{field.label}</label>
                    <input
                      id={field.name}
                      type="number"
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      {...register(field.name, { valueAsNumber: true })}
                      {...inputProps(field.name)}
                    />
                    {fieldError(field.name)}
                  </div>
                ))}
              </div>
            </>
          )}
          {step === 1 && (
            <div className="form-field">
              <label htmlFor="activityLevel">Twoja aktywność</label>
              <select id="activityLevel" {...register('activityLevel')}>
                {Object.entries(activities).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {fieldError('activityLevel')}
              <p className="input-hint">
                Wybierz poziom opisujący typowy tydzień, uwzględniając ruch w pracy i treningi.
              </p>
            </div>
          )}
          {step === 2 && (
            <>
              <div className="form-field">
                <label htmlFor="goal">Twój cel</label>
                <select id="goal" {...register('goal')}>
                  {Object.entries(goals).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                {fieldError('goal')}
              </div>
              <div className="form-field">
                <label htmlFor="budget">Budżet tygodniowy (zł)</label>
                <input
                  id="budget"
                  type="number"
                  min="0.01"
                  max="100000"
                  step="0.01"
                  {...register('budget', { valueAsNumber: true })}
                  {...inputProps('budget')}
                />
                {fieldError('budget')}
                <p className="input-hint">
                  Domyślny limit to 700 zł na tydzień. W planie jest zawsze 5 posiłków dziennie.
                </p>
              </div>
            </>
          )}
          {step === 3 && (
            <>
              <fieldset className="restriction-options">
                <legend>Wyklucz alergeny</legend>
                <p className="input-hint">Możesz zaznaczyć wiele pozycji.</p>
                {ALLERGENS.map((value) => (
                  <label key={value}>
                    <input type="checkbox" value={value} {...register('allergens')} />
                    <ShieldAlert size={16} aria-hidden="true" /> {allergens[value]}
                  </label>
                ))}
              </fieldset>
              <fieldset className="restriction-options">
                <legend>Typ diety</legend>
                {DIET_TYPES.map((value) => (
                  <label key={value}>
                    <input type="checkbox" value={value} {...register('diets')} />
                    {diets[value]}
                  </label>
                ))}
              </fieldset>
              <p className="input-hint">
                Więcej restrykcji zawęża wybór posiłków. System może poprosić o zmianę budżetu lub
                preferencji, jeśli nie znajdzie poprawnego planu.
              </p>
            </>
          )}
          <div className="profile-actions">
            {step > 0 && (
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep((value) => value - 1)}
              >
                Wstecz
              </button>
            )}
            <button type="submit" className="button primary">
              {isSubmitting ? 'Zapisuję…' : step === 3 ? 'Zapisz profil' : 'Dalej'}
            </button>
          </div>
        </fieldset>
        {failure && (
          <p className="error-message" role="alert">
            {failure}
          </p>
        )}
        {message && (
          <p className="success-message" role="status">
            {message}
          </p>
        )}
      </form>
      <aside className="order-panel profile-preview" aria-label="Podgląd celów żywieniowych">
        <h2>Twój dzienny cel</h2>
        <p className="input-hint">
          Podgląd zmienia się wraz z danymi. Ostateczne wartości potwierdzi serwer po zapisie.
        </p>
        {targets ? (
          <>
            <dl className="nutrition-targets">
              {(
                [
                  ['bmr', 'BMR - energia w spoczynku', 'kcal'],
                  ['tdee', 'TDEE - dzienne zapotrzebowanie', 'kcal'],
                  ['targetCalories', 'Cel kaloryczny', 'kcal'],
                  ['targetProteinG', 'Białko', 'g'],
                  ['targetCarbsG', 'Węglowodany', 'g'],
                  ['targetFatG', 'Tłuszcze', 'g'],
                ] as const
              ).map(([key, label, unit]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd
                    className={persisted && persisted[key] !== targets[key] ? 'target-changed' : ''}
                  >
                    {persisted && persisted[key] !== targets[key] && (
                      <>
                        <del>{persisted[key]}</del> →{' '}
                      </>
                    )}
                    <output aria-label={label}>{targets[key]}</output> {unit}
                  </dd>
                </div>
              ))}
            </dl>
            <figure aria-label="Rozkład kalorii między makroskładnikami">
              <PieChart width={220} height={200}>
                <Pie
                  data={macroData}
                  dataKey="kcal"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={55}
                  outerRadius={85}
                  isAnimationActive={false}
                >
                  {macroData.map((item) => (
                    <Cell key={item.name} fill={item.color} />
                  ))}
                </Pie>
              </PieChart>
              <figcaption>
                {macroData.map((item) => (
                  <span key={item.name} className="macro-key">
                    <i style={{ background: item.color }} />
                    {item.name}: {item.grams} g
                  </span>
                ))}
              </figcaption>
            </figure>
          </>
        ) : (
          <p role="status">
            Uzupełnij poprawne dane podstawowe, aby zobaczyć BMR, TDEE i cele makro.
          </p>
        )}
        <p className="input-hint">
          Obliczenia mają charakter informacyjny i nie zastępują porady dietetyka ani lekarza.
        </p>
      </aside>
    </div>
  );
}

export function NutritionProfilePage() {
  usePageTitle('Profil żywieniowy');
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ['nutrition-profile', user?.id],
    queryFn: async ({ signal }) => {
      const [profile, config] = await Promise.all([getProfile(signal), getProfileConfig(signal)]);
      return { profile, config };
    },
    retry: false,
    enabled: !!user,
    refetchOnWindowFocus: false,
  });
  return (
    <section className="admin-page">
      <span className="eyebrow">Twój punkt wyjścia</span>
      <h1>Profil żywieniowy</h1>
      {query.isPending && <p role="status">Wczytuję profil…</p>}
      {query.isError && (
        <div className="error-message" role="alert">
          {apiError(query.error)}{' '}
          <button type="button" className="text-link" onClick={() => void query.refetch()}>
            Spróbuj ponownie
          </button>
        </div>
      )}
      {query.data && user && (
        <ProfileEditor
          key={user.id}
          initial={query.data.profile}
          formula={query.data.config.bmrFormula}
          userId={user.id}
        />
      )}
    </section>
  );
}
