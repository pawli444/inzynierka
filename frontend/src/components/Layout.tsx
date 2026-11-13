import { ArrowUpRight, Leaf } from 'lucide-react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';

export function Layout() {
  const { status, user, session } = useAuth();
  const navigate = useNavigate();
  const [logoutError, setLogoutError] = useState('');
  const logout = async () => {
    setLogoutError('');
    try {
      await session.logout();
    } catch {
      setLogoutError(
        'Wylogowano z aplikacji, ale serwer nie potwierdził zakończenia sesji. Spróbuj ponownie po odzyskaniu połączenia.',
      );
    }
    navigate('/');
  };
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Przejdź do treści
      </a>
      <header className="site-header">
        <Link className="brand" to="/" aria-label="NutriPlan — strona główna">
          <span className="brand-icon">
            <Leaf size={23} aria-hidden="true" />
          </span>
          NutriPlan<span className="brand-dot">.</span>
        </Link>
        <nav aria-label="Nawigacja główna">
          <NavLink to="/" end>
            Na początek
          </NavLink>
          <NavLink to="/menu">Menu</NavLink>
          <NavLink to="/how-it-works">
            Jak to działa <ArrowUpRight size={15} aria-hidden="true" />
          </NavLink>
          {user ? (
            <>
              <NavLink to="/account">Moje konto</NavLink>
              <NavLink to="/profile">Profil żywieniowy</NavLink>
              <NavLink to="/meal-plan">Jadłospis</NavLink>
              <NavLink to="/orders">Moje zamówienia</NavLink>
              {user.role === 'ADMIN' && <NavLink to="/admin/orders/status">Zamówienia</NavLink>}
              {user.role === 'ADMIN' && <NavLink to="/admin/routes">Trasy dostaw</NavLink>}
              {user.role === 'COURIER' && <NavLink to="/courier/route">Moja trasa</NavLink>}
              <button className="nav-button" onClick={() => void logout()}>
                Wyloguj
              </button>
            </>
          ) : status === 'loading' ? (
            <span role="status">Chwila…</span>
          ) : (
            <NavLink to="/login">Zaloguj się</NavLink>
          )}
        </nav>
      </header>
      {logoutError && (
        <p className="error-message" role="alert">
          {logoutError}
        </p>
      )}
      <main id="main" className="main-container">
        <Outlet />
      </main>
      <footer className="site-footer">
        <span>NutriPlan © {new Date().getFullYear()}</span>
        <span>Małe decyzje. Dobry tydzień.</span>
      </footer>
    </div>
  );
}
