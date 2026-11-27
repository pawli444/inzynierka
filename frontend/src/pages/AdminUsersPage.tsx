import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminUserRole, getAdminUsers, updateAdminUser, type AdminUser } from '../api/admin-users';
import { apiError } from '../api/http';
import { AdminPagination } from '../components/AdminPagination';
import { ListSkeleton } from '../components/ListSkeleton';
import { ModalDialog } from '../components/ModalDialog';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const roles = { CLIENT: 'Klient', ADMIN: 'Administrator', COURIER: 'Kurier' };

export function AdminUsersPage() {
  usePageTitle('Konta użytkowników');
  const { user } = useAuth();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [role, setRole] = useState('');
  const [active, setActive] = useState('');
  const [target, setTarget] = useState<AdminUser | null>(null);
  const [notice, setNotice] = useState('');
  const key = ['admin-users', user?.id];
  const filters = { page, role: role || undefined, isActive: active || undefined };
  const list = useQuery({
    queryKey: [...key, filters],
    queryFn: ({ signal }) => getAdminUsers(filters, signal),
    retry: false,
  });
  const change = useMutation({
    mutationFn: updateAdminUser,
    onSuccess: async (account) => {
      setTarget(null);
      setNotice(account.isActive ? 'Konto zostało aktywowane.' : 'Konto zostało dezaktywowane.');
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['couriers', user?.id] }),
      ]);
    },
  });
  return (
    <section className="admin-page">
      <h1>Konta użytkowników</h1>
      <div className="form-row">
        <label className="form-field">
          Rola
          <select
            value={role}
            onChange={(event) => {
              setRole(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Wszystkie role</option>
            {adminUserRole.options.map((item) => (
              <option key={item} value={item}>
                {roles[item]}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          Aktywność
          <select
            value={active}
            onChange={(event) => {
              setActive(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Wszystkie konta</option>
            <option value="true">Aktywne</option>
            <option value="false">Nieaktywne</option>
          </select>
        </label>
      </div>
      {notice && (
        <p role="status" className="success-message">
          {notice}
        </p>
      )}
      {list.isPending && <ListSkeleton label="Wczytuję konta…" />}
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
          {list.data.data.length === 0 && <p>Brak kont dla tych filtrów.</p>}
          <ul className="admin-delivery-list">
            {list.data.data.map((account) => (
              <li key={account.id}>
                <strong>
                  {account.firstName} {account.lastName}
                </strong>
                <span>
                  {account.email} ·{' '}
                  {account.emailVerified ? 'Potwierdzony adres' : 'Niepotwierdzony adres'}
                </span>
                <span>
                  {roles[account.role]} · {account.isActive ? 'Aktywne' : 'Nieaktywne'}
                </span>
                <div className="form-actions">
                  <button
                    className="button secondary"
                    onClick={() => {
                      change.reset();
                      setNotice('');
                      setTarget(account);
                    }}
                    aria-label={`${account.isActive ? 'Dezaktywuj' : 'Aktywuj'} konto ${account.email}`}
                  >
                    {account.isActive ? 'Dezaktywuj' : 'Aktywuj'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <AdminPagination page={page} totalPages={list.data.meta.totalPages} setPage={setPage} />
        </>
      )}
      {target && (
        <ModalDialog
          titleId="account-status-title"
          busy={change.isPending}
          close={() => setTarget(null)}
        >
          <h2 id="account-status-title">
            {target.isActive ? 'Dezaktywuj konto' : 'Aktywuj konto'}
          </h2>
          <p>{target.email}</p>
          {target.isActive && (
            <p>
              {target.id === user?.id
                ? 'Po dezaktywacji stracisz dostęp do panelu.'
                : 'Po dezaktywacji użytkownik straci dostęp do konta.'}
            </p>
          )}
          {change.isError && (
            <p role="alert" className="error-message">
              {apiError(change.error)}
            </p>
          )}
          <div className="form-actions">
            <button
              className="button secondary"
              disabled={change.isPending}
              onClick={() => setTarget(null)}
            >
              Wróć
            </button>
            <button
              className="button primary"
              disabled={change.isPending}
              onClick={() => change.mutate({ id: target.id, isActive: !target.isActive })}
            >
              Potwierdź
            </button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
