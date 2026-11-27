import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_ORDER_TOTAL_PLN } from '@nutriplan/contracts';
import axios from 'axios';
import {
  discountCodeSchema,
  discountRules,
  discountTypes,
  disableDiscount,
  getDiscount,
  getDiscounts,
  saveDiscount,
  type Discount,
} from '../api/admin-discounts';
import { apiError } from '../api/http';
import { pln } from '../api/meals';
import { AdminPagination } from '../components/AdminPagination';
import { ListSkeleton } from '../components/ListSkeleton';
import { ModalDialog } from '../components/ModalDialog';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { parsePln } from '../lib/money-input';

const formatDate = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });

function localDate(iso?: string) {
  if (!iso) return '';
  const instant = new Date(iso);
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 23);
}

function DiscountEditor({
  discount,
  busy,
  error,
  save,
}: {
  discount?: Discount;
  busy: boolean;
  error: unknown;
  save: (input: Parameters<typeof saveDiscount>[0]) => void;
}) {
  const [type, setType] = useState(discount?.type ?? 'PERCENT');
  const [invalid, setInvalid] = useState('');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => String(fields.get(name) ?? '');
    const code = discountCodeSchema.safeParse(read('code'));
    const start = new Date(read('startsAt'));
    const end = new Date(read('expiresAt'));
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || start >= end) {
      setInvalid('Koniec ważności musi wypadać po rozpoczęciu.');
      return;
    }
    const rules = discountRules.safeParse({
      type,
      value: type === 'FIXED' ? parsePln(read('value')) : Number(read('value')),
      startsAt: start.toISOString(),
      expiresAt: end.toISOString(),
      maxUses: Number(read('maxUses')),
      maxUsesPerUser: Number(read('maxUsesPerUser')),
      minimumOrderPln: parsePln(read('minimumOrderPln')),
      enabled: discount?.enabled || fields.has('enabled'),
    });
    if (!discount && !code.success) {
      setInvalid('Kod musi mieć od 3 do 32 znaków. Użyj liter, cyfr, myślnika lub podkreślenia.');
    } else if (!rules.success || (type === 'PERCENT' && rules.data.value > 100)) {
      setInvalid('Sprawdź kwotę, procent (1–100) i limity użyć.');
    } else if (rules.data.maxUsesPerUser > rules.data.maxUses) {
      setInvalid('Limit na osobę musi być mniejszy lub równy łącznemu limitowi.');
    } else {
      setInvalid('');
      save({ rules: rules.data, target: discount ? { id: discount.id } : { code: code.data! } });
    }
  };
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        {!discount && (
          <label className="form-field">
            Kod
            <input name="code" required minLength={3} maxLength={32} autoComplete="off" />
          </label>
        )}
        <div className="form-row">
          <label className="form-field">
            Rodzaj rabatu
            <select
              value={type}
              onChange={(event) => setType(discountTypes.parse(event.target.value))}
            >
              <option value="PERCENT">Procentowy</option>
              <option value="FIXED">Kwotowy</option>
            </select>
          </label>
          <label className="form-field">
            {type === 'PERCENT' ? 'Rabat (%)' : 'Rabat (zł)'}
            <input
              name="value"
              key={type}
              required
              type="number"
              min={type === 'PERCENT' ? 1 : 0.01}
              max={type === 'PERCENT' ? 100 : MAX_ORDER_TOTAL_PLN / 100}
              step={type === 'PERCENT' ? 1 : '0.01'}
              defaultValue={
                discount?.type === type ? discount.value / (type === 'FIXED' ? 100 : 1) : ''
              }
            />
          </label>
        </div>
        <div className="form-row">
          <label className="form-field">
            Początek (czas lokalny)
            <input
              name="startsAt"
              type="datetime-local"
              step="0.001"
              required
              defaultValue={localDate(discount?.startsAt)}
            />
          </label>
          <label className="form-field">
            Koniec (czas lokalny)
            <input
              name="expiresAt"
              type="datetime-local"
              step="0.001"
              required
              defaultValue={localDate(discount?.expiresAt)}
            />
          </label>
        </div>
        <div className="form-row">
          <label className="form-field">
            Łączny limit użyć
            <input
              name="maxUses"
              required
              type="number"
              min={1}
              max={2_147_483_647}
              defaultValue={discount?.maxUses ?? 100}
            />
          </label>
          <label className="form-field">
            Limit na osobę
            <input
              name="maxUsesPerUser"
              required
              type="number"
              min={1}
              max={2_147_483_647}
              defaultValue={discount?.maxUsesPerUser ?? 1}
            />
          </label>
        </div>
        <label className="form-field">
          Minimalna wartość zamówienia (zł)
          <input
            name="minimumOrderPln"
            required
            type="number"
            step="0.01"
            min={0}
            max={MAX_ORDER_TOTAL_PLN / 100}
            defaultValue={(discount?.minimumOrderPln ?? 0) / 100}
          />
        </label>
        {!discount?.enabled && (
          <label>
            <input type="checkbox" name="enabled" defaultChecked={!discount} /> Kod włączony
          </label>
        )}
      </fieldset>
      {invalid && (
        <p role="alert" className="error-message">
          {invalid}
        </p>
      )}
      {error != null && (
        <p role="alert" className="error-message">
          {axios.isAxiosError(error) && error.response?.status === 409 && !discount
            ? 'Ten kod już istnieje.'
            : apiError(error)}
        </p>
      )}
      <button className="button primary" disabled={busy} type="submit">
        {busy ? 'Zapisuję…' : 'Zapisz kod'}
      </button>
    </form>
  );
}

export function AdminDiscountsPage() {
  usePageTitle('Kody rabatowe');
  const { user } = useAuth();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<null | 'new' | { id: string }>(null);
  const [confirmation, setConfirmation] = useState<Discount | null>(null);
  const [notice, setNotice] = useState('');
  const key = ['admin-discounts', user?.id];
  const list = useQuery({
    queryKey: [...key, 'list', page],
    queryFn: ({ signal }) => getDiscounts(page, signal),
  });
  const editId = editor && editor !== 'new' ? editor.id : '';
  const detail = useQuery({
    queryKey: [...key, 'details', editId],
    queryFn: ({ signal }) => getDiscount(editId, signal),
    enabled: !!editId,
    retry: false,
  });
  const save = useMutation({
    mutationFn: saveDiscount,
    onSuccess: async (_data, { target }) => {
      setEditor(null);
      setNotice('Zapisano kod rabatowy.');
      if ('code' in target) setPage(1);
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const disable = useMutation({
    mutationFn: disableDiscount,
    onSuccess: async () => {
      setConfirmation(null);
      setNotice('Kod rabatowy został wyłączony.');
      await client.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <section className="admin-page">
      <h1>Kody rabatowe</h1>
      <button
        className="button primary"
        onClick={() => {
          save.reset();
          setNotice('');
          setEditor('new');
        }}
      >
        Dodaj kod
      </button>
      {notice && (
        <p role="status" className="success-message">
          {notice}
        </p>
      )}
      {list.isPending && <ListSkeleton label="Wczytuję kody…" />}
      {list.isError && (
        <p role="alert" className="error-message">
          {apiError(list.error)}{' '}
          <button className="text-link" onClick={() => void list.refetch()}>
            Odśwież
          </button>
        </p>
      )}
      {list.data && (
        <>
          {!list.data.data.length && <p>Brak kodów na tej stronie.</p>}
          <ul className="admin-delivery-list">
            {list.data.data.map((item) => (
              <li key={item.id}>
                <strong>
                  {item.code} · {item.type === 'PERCENT' ? `${item.value}%` : pln(item.value)}
                </strong>
                <span>
                  {item.enabled ? 'Włączony' : 'Wyłączony'} · Użycia {item.uses} / {item.maxUses}
                </span>
                <span>
                  {formatDate.format(new Date(item.startsAt))} –{' '}
                  {formatDate.format(new Date(item.expiresAt))}
                </span>
                <div className="form-actions">
                  <button
                    className="button secondary"
                    onClick={() => {
                      save.reset();
                      setNotice('');
                      setEditor({ id: item.id });
                    }}
                    aria-label={`Szczegóły: ${item.code}`}
                  >
                    Szczegóły i edycja
                  </button>
                  {item.enabled && (
                    <button
                      className="button secondary"
                      onClick={() => {
                        disable.reset();
                        setNotice('');
                        setConfirmation(item);
                      }}
                      aria-label={`Wyłącz ${item.code}`}
                    >
                      Wyłącz kod
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <AdminPagination page={page} totalPages={list.data.meta.totalPages} setPage={setPage} />
        </>
      )}
      {editor && (
        <ModalDialog titleId="discount-editor" busy={save.isPending} close={() => setEditor(null)}>
          <h2 id="discount-editor">
            {editor === 'new' ? 'Dodaj kod rabatowy' : `Kod ${detail.data?.code ?? 'rabatowy'}`}
          </h2>
          {editId && detail.isPending && <p role="status">Wczytuję szczegóły…</p>}
          {editId && detail.isError && (
            <p role="alert" className="error-message">
              {apiError(detail.error)}{' '}
              <button className="text-link" onClick={() => void detail.refetch()}>
                Odśwież
              </button>
            </p>
          )}
          {detail.data && (
            <p>
              Użycia {detail.data.uses} / {detail.data.maxUses}
            </p>
          )}
          {(editor === 'new' || detail.data) && (
            <DiscountEditor
              key={editId}
              discount={detail.data}
              busy={save.isPending}
              error={save.error}
              save={save.mutate}
            />
          )}
          <button
            className="button secondary"
            disabled={save.isPending}
            onClick={() => setEditor(null)}
          >
            Zamknij
          </button>
        </ModalDialog>
      )}
      {confirmation && (
        <ModalDialog
          titleId="disable-discount"
          busy={disable.isPending}
          close={() => setConfirmation(null)}
        >
          <h2 id="disable-discount">Wyłącz kod {confirmation.code}</h2>
          <p>Kod przestanie obniżać cenę nowych zamówień.</p>
          {disable.isError && (
            <p role="alert" className="error-message">
              {apiError(disable.error)}
            </p>
          )}
          <div className="form-actions">
            <button
              className="button secondary"
              disabled={disable.isPending}
              onClick={() => setConfirmation(null)}
            >
              Wróć
            </button>
            <button
              className="button primary"
              disabled={disable.isPending}
              onClick={() => disable.mutate(confirmation.id)}
            >
              Potwierdź wyłączenie
            </button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
