import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { orderMealSlots } from '@nutriplan/contracts';
import {
  courierProfile,
  getCourierProfile,
  saveCourierProfile,
  type CourierProfile,
  type getCouriers,
} from '../api/routes';
import { apiError } from '../api/http';
import { ModalDialog } from './ModalDialog';

const boundaries = [
  { name: 'west', label: 'Długość zachodnia', limit: 180 },
  { name: 'south', label: 'Szerokość południowa', limit: 90 },
  { name: 'east', label: 'Długość wschodnia', limit: 180 },
  { name: 'north', label: 'Szerokość północna', limit: 90 },
];

function ProfileForm({
  profile,
  save,
  busy,
  error,
}: {
  profile: CourierProfile | null;
  save: (profile: CourierProfile) => void;
  busy: boolean;
  error: unknown;
}) {
  const [limited, setLimited] = useState(!!profile?.area);
  const [validation, setValidation] = useState('');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const result = courierProfile.safeParse({
      capacityBoxes: Number(fields.get('capacityBoxes')),
      workFrom: fields.get('workFrom'),
      workTo: fields.get('workTo'),
      area: limited ? boundaries.map(({ name }) => Number(fields.get(name))) : null,
    });
    if (!result.success) {
      setValidation('Sprawdź pojemność, kolejność godzin i współrzędne granic.');
      return;
    }
    setValidation('');
    save(result.data);
  };
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label className="form-field">
          Pojemność (liczba pudełek)
          <input
            name="capacityBoxes"
            type="number"
            min={orderMealSlots.length}
            max={2_147_483_647}
            required
            defaultValue={profile?.capacityBoxes}
          />
        </label>
        <div className="form-row">
          <label className="form-field">
            Początek zmiany (UTC)
            <input
              name="workFrom"
              required
              type="time"
              defaultValue={profile?.workFrom ?? '06:00'}
            />
          </label>
          <label className="form-field">
            Koniec zmiany (UTC)
            <input name="workTo" required type="time" defaultValue={profile?.workTo ?? '14:00'} />
          </label>
        </div>
        <label>
          <input
            type="checkbox"
            checked={limited}
            onChange={(event) => setLimited(event.target.checked)}
          />{' '}
          Ogranicz obszar kuriera
        </label>
        <div hidden={!limited}>
          <div className="form-row">
            {boundaries.map(({ name, label, limit }, index) => (
              <label className="form-field" key={name}>
                {label}
                <input
                  name={name}
                  type="number"
                  step="any"
                  min={-limit}
                  max={limit}
                  required={limited}
                  disabled={!limited}
                  defaultValue={profile?.area?.[index]}
                />
              </label>
            ))}
          </div>
        </div>
      </fieldset>
      {validation && (
        <p role="alert" className="error-message">
          {validation}
        </p>
      )}
      {error != null && (
        <p role="alert" className="error-message">
          {apiError(error)}
        </p>
      )}
      <button className="button primary" type="submit" disabled={busy}>
        {busy ? 'Zapisuję…' : 'Zapisz ustawienia'}
      </button>
    </form>
  );
}

export function CourierProfileEditor({
  adminId,
  couriers,
  close,
  saved,
}: {
  adminId: string;
  couriers: Awaited<ReturnType<typeof getCouriers>>;
  close: () => void;
  saved: () => void;
}) {
  const client = useQueryClient();
  const [id, setId] = useState(couriers[0]?.id ?? '');
  const queryKey = ['courier-profile', adminId, id];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getCourierProfile(id, signal),
    enabled: !!id,
    retry: false,
  });
  const save = useMutation({
    mutationFn: saveCourierProfile,
    onSuccess: (profile) => {
      client.setQueryData(queryKey, profile);
      saved();
    },
  });
  return (
    <ModalDialog titleId="courier-profile-title" busy={save.isPending} close={close}>
      <h2 id="courier-profile-title">Ustawienia kuriera</h2>
      <label className="form-field">
        Konto kuriera
        <select
          value={id}
          disabled={save.isPending}
          onChange={(event) => {
            save.reset();
            setId(event.target.value);
          }}
        >
          {couriers.map((courier) => (
            <option key={courier.id} value={courier.id}>
              {courier.firstName} {courier.lastName}
            </option>
          ))}
        </select>
      </label>
      {query.isPending && <p role="status">Wczytuję ustawienia…</p>}
      {query.isError && (
        <p role="alert" className="error-message">
          {apiError(query.error)}{' '}
          <button className="text-link" onClick={() => void query.refetch()}>
            Odśwież
          </button>
        </p>
      )}
      {query.isSuccess && (
        <>
          {query.data === null && <p>Uzupełnij ustawienia przed przydziałem wielu tras.</p>}
          <ProfileForm
            key={id}
            profile={query.data}
            busy={save.isPending}
            error={save.error}
            save={(profile) => save.mutate({ id, profile })}
          />
        </>
      )}
      <button className="button secondary" disabled={save.isPending} onClick={close}>
        Zamknij
      </button>
    </ModalDialog>
  );
}
