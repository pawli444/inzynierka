import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { MapPin } from 'lucide-react';
import {
  addressInputSchema,
  deleteAddress,
  getAddresses,
  updateAddress,
  type Address,
} from '../api/checkout';
import { apiError } from '../api/http';
import { ModalDialog } from './ModalDialog';

const editSchema = addressInputSchema.extend({
  label: z.string().trim().min(1, 'Podaj nazwę adresu.').max(100),
});
type Changes = z.infer<typeof editSchema>;
const fields = [
  { field: 'label', label: 'Nazwa adresu', autoComplete: 'off' },
  { field: 'street', label: 'Ulica i numer', autoComplete: 'street-address' },
  { field: 'city', label: 'Miejscowość', autoComplete: 'address-level2' },
  { field: 'postalCode', label: 'Kod pocztowy', autoComplete: 'postal-code' },
] as const;

function EditAddress({
  address,
  busy,
  onSave,
}: {
  address: Address;
  busy: boolean;
  onSave: (data: Changes) => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, dirtyFields },
  } = useForm<Changes>({
    defaultValues: address,
    resolver: zodResolver(editSchema),
  });
  return (
    <form onSubmit={handleSubmit(onSave)} noValidate>
      {fields.map(({ field, label, autoComplete }) => (
        <div className="form-field" key={field}>
          <label htmlFor={`address-book-${field}`}>{label}</label>
          <input
            id={`address-book-${field}`}
            autoComplete={autoComplete}
            aria-invalid={!!errors[field]}
            aria-describedby={errors[field] ? `address-book-${field}-error` : undefined}
            {...register(field)}
          />
          {errors[field] && (
            <p id={`address-book-${field}-error`} className="field-error">
              {errors[field].message}
            </p>
          )}
        </div>
      ))}
      <button className="button primary" disabled={busy || !Object.keys(dirtyFields).length}>
        Zapisz adres
      </button>
    </form>
  );
}

export function AddressBook({ userId }: { userId: string }) {
  const client = useQueryClient();
  const key = ['addresses', userId];
  const [choice, setChoice] = useState<{ address: Address; kind: 'edit' | 'remove' }>();
  const [notice, setNotice] = useState('');
  const addresses = useQuery({ queryKey: key, queryFn: ({ signal }) => getAddresses(signal) });
  const save = useMutation({
    mutationFn: async (command: {
      id: string;
      changes?: Partial<Changes & { isDefault: boolean }>;
    }) => {
      if (command.changes) await updateAddress(command.id, command.changes);
      else await deleteAddress(command.id);
    },
    onSuccess: async (_data, command) => {
      setNotice(
        command.changes ? 'Adres został zapisany.' : 'Adres został usunięty z książki adresowej.',
      );
      setChoice(undefined);
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const close = () => {
    setChoice(undefined);
    save.reset();
  };
  const select = (address: Address, kind: 'edit' | 'remove') => {
    save.reset();
    setNotice('');
    setChoice({ address, kind });
  };
  return (
    <section className="account-card" aria-labelledby="address-book-title">
      <header className="account-card-header">
        <span className="account-icon">
          <MapPin size={20} aria-hidden="true" />
        </span>
        <h2 id="address-book-title">Adresy dostaw</h2>
      </header>
      {notice && (
        <p role="status" className="account-muted">
          {notice}
        </p>
      )}
      {addresses.isPending && (
        <p role="status" className="account-muted">
          Wczytuję adresy…
        </p>
      )}
      {addresses.isError && (
        <p role="alert">
          Nie udało się wczytać adresów.{' '}
          <button type="button" className="text-link" onClick={() => void addresses.refetch()}>
            Ponów
          </button>
        </p>
      )}
      {save.isError && !choice && (
        <p role="alert" className="error-message">
          {apiError(save.error)}
        </p>
      )}
      {addresses.data?.length === 0 && (
        <p className="account-empty">Pierwszy adres dodasz przy składaniu zamówienia.</p>
      )}
      <ul className="account-addresses">
        {addresses.data?.map((address) => (
          <li key={address.id}>
            <p className="account-address-title">
              <strong>{address.label}</strong>
              {address.isDefault && <span>Domyślny</span>}
            </p>
            <p className="account-muted">
              {address.street}, {address.postalCode} {address.city}
            </p>
            <div className="account-address-actions">
              <button
                type="button"
                className="text-link"
                disabled={save.isPending}
                onClick={() => select(address, 'edit')}
              >
                Edytuj<span className="sr-only"> {address.label}</span>
              </button>
              {!address.isDefault && (
                <button
                  type="button"
                  className="text-link"
                  disabled={save.isPending}
                  onClick={() => {
                    setNotice('');
                    save.mutate({ id: address.id, changes: { isDefault: true } });
                  }}
                >
                  Ustaw jako domyślny<span className="sr-only"> {address.label}</span>
                </button>
              )}
              <button
                type="button"
                className="text-link"
                disabled={save.isPending}
                onClick={() => select(address, 'remove')}
              >
                Usuń<span className="sr-only"> {address.label}</span>
              </button>
            </div>
          </li>
        ))}
      </ul>
      {choice && (
        <ModalDialog titleId="address-action-title" close={close} busy={save.isPending}>
          <h2 id="address-action-title">
            {choice.kind === 'edit' ? 'Edytuj adres' : 'Usuń zapisany adres'}
          </h2>
          {choice.kind === 'edit' ? (
            <EditAddress
              address={choice.address}
              busy={save.isPending}
              onSave={(data) => {
                const changes = Object.fromEntries(
                  fields
                    .filter(({ field }) => data[field] !== choice.address[field])
                    .map(({ field }) => [field, data[field]]),
                );
                if (Object.keys(changes).length) save.mutate({ id: choice.address.id, changes });
              }}
            />
          ) : (
            <>
              <p>
                {choice.address.street}, {choice.address.postalCode} {choice.address.city}. Złożone
                zamówienia zachowają dotychczasowy adres dostawy.
              </p>
              <button
                type="button"
                className="button primary"
                disabled={save.isPending}
                onClick={() => save.mutate({ id: choice.address.id })}
              >
                Usuń adres
              </button>
            </>
          )}
          {save.isError && (
            <p role="alert" className="error-message">
              {apiError(save.error)}
            </p>
          )}
          <button
            type="button"
            className="button secondary mt-3"
            disabled={save.isPending}
            onClick={close}
          >
            Anuluj
          </button>
        </ModalDialog>
      )}
    </section>
  );
}
