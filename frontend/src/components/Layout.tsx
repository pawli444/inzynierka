import { ArrowUpRight, Leaf, Menu, X } from 'lucide-react';
import { Link, NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { AdvisorWidget } from './AdvisorWidget';

export function Layout() {
  const { status, user, session } = useAuth();
  const navigate = useNavigate(),
    location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const previousPath = useRef(location.pathname);
  useEffect(() => {
    if (previousPath.current !== location.pathname) {
      setMenuOpen(false);
      document.getElementById('main')?.focus({ preventScroll: true });
      previousPath.current = location.pathname;
    }
  }, [location.pathname]);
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
      <header
        className="site-header"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            setMenuOpen(false);
            menuButton.current?.focus();
          }
        }}
      >
        <Link className="brand" to="/" aria-label="NutriPlan — strona główna">
          <span className="brand-icon">
            <Leaf size={23} aria-hidden="true" />
          </span>
          NutriPlan<span className="brand-dot">.</span>
        </Link>
        <button
          type="button"
          ref={menuButton}
          className="mobile-menu-button"
          aria-label={menuOpen ? 'Zamknij menu' : 'Otwórz menu'}
          aria-controls="site-navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}{' '}
          Menu
        </button>
        <nav
          id="site-navigation"
          className={menuOpen ? 'site-navigation-open' : ''}
          aria-label="Nawigacja główna"
        >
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
              {user.role === 'ADMIN' && <NavLink to="/admin">Administracja</NavLink>}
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
      <main id="main" tabIndex={-1} className="main-container">
        <Suspense fallback={<p role="status">Wczytuję stronę…</p>}>
          <Outlet />
        </Suspense>
      </main>
      <footer className="site-footer">
        <span>NutriPlan © {new Date().getFullYear()}</span>
        <span>Małe decyzje. Dobry tydzień.</span>
      </footer>
      {user && location.pathname !== '/advisor' && <AdvisorWidget key={user.id} />}
    </div>
  );
}
