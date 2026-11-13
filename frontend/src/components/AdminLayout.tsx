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
          <NavLink to="/admin/routes">Trasy dostaw</NavLink>
        </nav>
      </aside>
      <div className="admin-content">
        <Outlet />
      </div>
    </div>
  );
}
