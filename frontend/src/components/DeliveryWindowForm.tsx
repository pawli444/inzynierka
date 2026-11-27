import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ChevronDown } from 'lucide-react';
import { api, apiError } from '../api/http';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const windowSchema = z
  .object({ timeWindowFrom: clock, timeWindowTo: clock })
  .refine(({ timeWindowFrom, timeWindowTo }) => timeWindowFrom < timeWindowTo);
type DeliveryWindow = z.infer<typeof windowSchema>;

export function DeliveryWindowForm({ userId }: { userId: string }) {
  const path = '/delivery/preferences';
  const client = useQueryClient();
  const key = ['delivery-preferences', userId];
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DeliveryWindow>();
  const [invalid, setInvalid] = useState(false);
  const query = useQuery({
    queryKey: key,
    enabled: open,
    queryFn: async ({ signal }) => windowSchema.parse((await api.get(path, { signal })).data.data),
  });
  const save = useMutation({
    mutationFn: async (window: DeliveryWindow) =>
      windowSchema.parse((await api.patch(path, window)).data.data),
    onSuccess: (window) => {
      client.setQueryData(key, window);
      setDraft(undefined);
    },
  });
  const value = draft ?? query.data;
  const change = (field: keyof DeliveryWindow, time: string) => {
    if (!value) return;
    setDraft({ ...value, [field]: time });
    setInvalid(false);
    save.reset();
  };
  return (
    <details className="customer-help" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        Preferowane godziny dostawy{' '}
        <ChevronDown size={18} className="shrink-0" aria-hidden="true" />
      </summary>
      {open && (
        <div className="pb-5">
          <p className="input-hint mb-3">
            Godziny podaj w UTC. Zapis dotyczy nowych dostaw i nie zmienia okien zapisanych przy
            wcześniejszych dostawach.
          </p>
          {query.isPending && <p role="status">Wczytuję preferencje…</p>}
          {query.isError && (
            <p role="alert">
              Nie udało się wczytać preferencji.{' '}
              <button className="text-link" type="button" onClick={() => void query.refetch()}>
                Ponów
              </button>
            </p>
          )}
          {value && (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const parsed = windowSchema.safeParse(value);
                if (!parsed.success) setInvalid(true);
                else save.mutate(parsed.data);
              }}
            >
              <div className="form-row">
                <div className="form-field">
                  <label htmlFor="delivery-window-from">Od (UTC)</label>
                  <input
                    id="delivery-window-from"
                    type="time"
                    value={value.timeWindowFrom}
                    disabled={save.isPending}
                    onChange={(event) => change('timeWindowFrom', event.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="delivery-window-to">Do (UTC)</label>
                  <input
                    id="delivery-window-to"
                    type="time"
                    value={value.timeWindowTo}
                    disabled={save.isPending}
                    onChange={(event) => change('timeWindowTo', event.target.value)}
                  />
                </div>
              </div>
              {invalid && (
                <p className="error-message" role="alert">
                  Podaj dwie godziny. Początek musi być przed końcem tego samego dnia.
                </p>
              )}
              {save.isError && (
                <p className="error-message" role="alert">
                  {apiError(save.error)}
                </p>
              )}
              {save.isSuccess && (
                <p className="success-message" role="status">
                  Godziny zostały zapisane.
                </p>
              )}
              <button className="button primary" type="submit" disabled={!draft || save.isPending}>
                Zapisz godziny
              </button>
            </form>
          )}
        </div>
      )}
    </details>
  );
}
