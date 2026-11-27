import { ListSkeleton } from '../components/ListSkeleton';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getAdminMeals,
  getMenuDictionaries,
  saveAdminMeal,
  deleteAdminMeal,
  bulkMealAvailability,
  type AdminMeal,
} from '../api/admin-menu';
import { categoryLabels, pln } from '../api/meals';
import { apiError } from '../api/http';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
import { AdminMealForm } from './AdminMealForm';
import { ModalDialog } from '../components/ModalDialog';
export function AdminMenuPage() {
  usePageTitle('Katalog administratora');
  const { user } = useAuth(),
    client = useQueryClient();
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(''),
    [q, setQ] = useState(''),
    [available, setAvailable] = useState('');
  const [editing, setEditing] = useState<AdminMeal | 'new' | null>(null),
    [removing, setRemoving] = useState<AdminMeal | null>(null),
    [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkTarget, setBulkTarget] = useState<boolean | null>(null);
  const list = useQuery({
    queryKey: ['admin-menu', user?.id, page, q, available],
    queryFn: ({ signal }) =>
      getAdminMeals({ page, q: q || undefined, available: available || undefined }, signal),
    retry: false,
  });
  const dictionaries = useQuery({
    queryKey: ['menu-dictionaries', user?.id],
    queryFn: ({ signal }) => getMenuDictionaries(signal),
    retry: false,
  });
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['admin-menu'] }),
      client.invalidateQueries({ queryKey: ['menu'] }),
      client.invalidateQueries({ queryKey: ['meal'] }),
    ]);
  };
  const save = useMutation({
    mutationFn: saveAdminMeal,
    onSuccess: async () => {
      setEditing(null);
      setNotice('Posiłek zapisany. Dostępne pozycje są już widoczne w menu klienta.');
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: deleteAdminMeal,
    onSuccess: async () => {
      setRemoving(null);
      setNotice('Posiłek wyłączony z menu klienta. Historia zamówień została zachowana.');
      await refresh();
    },
  });
  const bulk = useMutation({
    mutationFn: bulkMealAvailability,
    onSuccess: async ({ updated }) => {
      setBulkTarget(null);
      setSelected([]);
      setNotice(`Zmieniono dostępność pozycji: ${updated}.`);
      await refresh();
    },
  });
  const busy = save.isPending || remove.isPending || bulk.isPending;
  const visibleIds = list.data?.data.map(({ id }) => id) ?? [];
  const selectedIds = selected.filter((id) => visibleIds.includes(id));
  const allSelected = visibleIds.length > 0 && selectedIds.length === visibleIds.length;
  return (
    <section className="admin-page">
      <span className="eyebrow">Katalog</span>
      <h1>Zarządzaj posiłkami</h1>
      <p>Dodawaj posiłki, edytuj skład i cenę oraz wyłączaj pozycje z oferty.</p>
      <button
        className="button primary"
        disabled={busy || dictionaries.isPending || dictionaries.isError}
        onClick={() => {
          setEditing('new');
          setNotice('');
          save.reset();
        }}
      >
        Dodaj posiłek
      </button>
      <form
        className="admin-menu-filters"
        onSubmit={(event) => {
          event.preventDefault();
          setQ(search.trim());
          setSelected([]);
          setPage(1);
        }}
      >
        <div className="form-field">
          <label htmlFor="admin-search">Szukaj po nazwie</label>
          <input
            id="admin-search"
            maxLength={100}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="admin-available">Dostępność</label>
          <select
            id="admin-available"
            value={available}
            onChange={(e) => {
              setAvailable(e.target.value);
              setSelected([]);
              setPage(1);
            }}
          >
            <option value="">Wszystkie</option>
            <option value="true">Dostępne</option>
            <option value="false">Wyłączone</option>
          </select>
        </div>
        <button className="button secondary">Szukaj</button>
      </form>
      {notice && (
        <p role="status" className="success-message">
          {notice}
        </p>
      )}
      {(list.isPending || dictionaries.isPending) && (
        <ListSkeleton label="Wczytuję katalog i składniki…" />
      )}
      {(list.isError || dictionaries.isError) && (
        <p role="alert" className="error-message">
          {apiError(list.error ?? dictionaries.error)}{' '}
          <button
            className="text-link"
            onClick={() => {
              void list.refetch();
              void dictionaries.refetch();
            }}
          >
            Spróbuj ponownie
          </button>
        </p>
      )}
      {editing && dictionaries.data && (
        <AdminMealForm
          key={editing === 'new' ? 'new' : editing.id}
          meal={editing === 'new' ? undefined : editing}
          {...dictionaries.data}
          busy={busy}
          cancel={() => {
            setEditing(null);
            save.reset();
          }}
          save={(meal) => save.mutate({ id: editing === 'new' ? undefined : editing.id, meal })}
        />
      )}
      {save.isError && (
        <p role="alert" className="error-message">
          {apiError(
            save.error,
            'Nie udało się zapisać posiłku. Sprawdź unikalność slugu, gramaturę i spójność makro.',
          )}
        </p>
      )}
      {list.data && !list.isError && (
        <>
          <p>Znaleziono {list.data.meta.total} posiłków.</p>
          {visibleIds.length > 0 && (
            <div className="form-actions">
              <span>Zaznaczono {selectedIds.length} z tej strony</span>
              <button
                className="button secondary"
                disabled={busy || !selectedIds.length}
                onClick={() => {
                  bulk.reset();
                  setNotice('');
                  setBulkTarget(true);
                }}
              >
                Włącz zaznaczone
              </button>
              <button
                className="button secondary"
                disabled={busy || !selectedIds.length}
                onClick={() => {
                  bulk.reset();
                  setNotice('');
                  setBulkTarget(false);
                }}
              >
                Wyłącz zaznaczone
              </button>
            </div>
          )}
          {!list.data.data.length ? (
            <p className="order-panel">
              Brak posiłków dla tych filtrów. Zmień wyszukiwanie lub dodaj pierwszą pozycję.
            </p>
          ) : (
            <div className="admin-table-scroll" tabIndex={0} aria-label="Tabela posiłków">
              <table className="admin-table">
                <caption>Katalog posiłków, strona {page}</caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        aria-label="Zaznacz pozycje na tej stronie"
                        disabled={busy}
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? [] : visibleIds)}
                      />
                    </th>
                    <th scope="col">Posiłek</th>
                    <th scope="col">Kategoria</th>
                    <th scope="col">Cena</th>
                    <th scope="col">Stan</th>
                    <th scope="col">Akcje</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.data.map((meal) => (
                    <tr key={meal.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Zaznacz ${meal.name}`}
                          checked={selectedIds.includes(meal.id)}
                          disabled={busy}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((ids) =>
                              checked ? [...ids, meal.id] : ids.filter((id) => id !== meal.id),
                            );
                          }}
                        />
                      </td>
                      <th scope="row">
                        {meal.name}
                        <small>{meal.calories} kcal</small>
                      </th>
                      <td>{categoryLabels[meal.category]}</td>
                      <td>{pln(meal.pricePln)}</td>
                      <td>{meal.isAvailable ? 'Dostępny' : 'Wyłączony'}</td>
                      <td>
                        <button
                          className="text-link"
                          disabled={busy}
                          onClick={() => {
                            setEditing(meal);
                            save.reset();
                            setNotice('');
                          }}
                        >
                          Edytuj <span className="sr-only">{meal.name}</span>
                        </button>
                        {meal.isAvailable && (
                          <button
                            className="text-link"
                            disabled={busy}
                            onClick={() => {
                              setRemoving(meal);
                              remove.reset();
                            }}
                          >
                            Wyłącz <span className="sr-only">{meal.name}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <nav className="pagination" aria-label="Strony katalogu">
            <button
              className="button secondary"
              disabled={busy || page <= 1 || list.isFetching}
              onClick={() => {
                setSelected([]);
                setPage((value) => value - 1);
              }}
            >
              Poprzednia
            </button>
            <span>
              Strona {page} z {Math.max(1, list.data.meta.totalPages)}
            </span>
            <button
              className="button secondary"
              disabled={busy || page >= list.data.meta.totalPages || list.isFetching}
              onClick={() => {
                setSelected([]);
                setPage((value) => value + 1);
              }}
            >
              Następna
            </button>
          </nav>
        </>
      )}
      {bulkTarget !== null && (
        <ModalDialog
          titleId="bulk-meal-title"
          busy={bulk.isPending}
          close={() => setBulkTarget(null)}
        >
          <h2 id="bulk-meal-title">{bulkTarget ? 'Włącz' : 'Wyłącz'} zaznaczone posiłki</h2>
          <p>Liczba pozycji {selectedIds.length}.</p>
          {bulk.isError && (
            <p role="alert" className="error-message">
              {apiError(bulk.error)}
            </p>
          )}
          <div className="form-actions">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setBulkTarget(null)}
            >
              Wróć
            </button>
            <button
              className="button primary"
              disabled={busy || !selectedIds.length}
              onClick={() => bulk.mutate({ ids: selectedIds, isAvailable: bulkTarget })}
            >
              Potwierdź zmianę
            </button>
          </div>
        </ModalDialog>
      )}
      {removing && (
        <div className="order-panel" role="region" aria-label="Potwierdzenie wyłączenia">
          <h2>Wyłączyć {removing.name}?</h2>
          <p>Pozycja zniknie z menu klienta. Możesz przywrócić dostępność w formularzu edycji.</p>
          <div className="form-actions">
            <button
              className="button primary"
              disabled={busy}
              onClick={() => remove.mutate(removing.id)}
            >
              Potwierdź wyłączenie
            </button>
            <button className="button secondary" disabled={busy} onClick={() => setRemoving(null)}>
              Zostaw w menu
            </button>
          </div>
        </div>
      )}
      {remove.isError && (
        <p role="alert" className="error-message">
          {apiError(remove.error)}
        </p>
      )}
    </section>
  );
}
