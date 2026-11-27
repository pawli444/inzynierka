import { Suspense } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
export function AdminLayout() {
  return (
    <div className="admin-shell">
      <aside>
        <h2>Administracja</h2>
        <nav aria-label="Panel administratora">
          <NavLink to="/admin/menu" end>
            Katalog posiłków
          </NavLink>
          <NavLink to="/admin/menu/import">Import CSV</NavLink>
          <NavLink to="/admin/orders/status">Statusy zamówień</NavLink>
          <NavLink to="/admin/orders/discounts">Kody rabatowe</NavLink>
          <NavLink to="/admin/users">Konta użytkowników</NavLink>
          <NavLink to="/admin/notifications">Powiadomienia</NavLink>
          <NavLink to="/admin/routes">Trasy dostaw</NavLink>
          <NavLink to="/admin/benchmarks">Benchmarki</NavLink>
        </nav>
      </aside>
      <div className="admin-content">
        <Suspense fallback={<p role="status">Wczytuję stronę…</p>}>
          <Outlet />
        </Suspense>
      </div>
    </div>
  );
}
