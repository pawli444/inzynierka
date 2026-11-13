import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

export function ProtectedRoute({
  admin = false,
  courier = false,
}: {
  admin?: boolean;
  courier?: boolean;
}) {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading')
    return (
      <p className="reading-page" role="status">
        Przygotowujemy Twoje konto…
      </p>
    );
  if (!user)
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if ((admin && user.role !== 'ADMIN') || (courier && user.role !== 'COURIER'))
    return (
      <section className="reading-page">
        <h1>Brak dostępu</h1>
        <p>
          {courier
            ? 'Ta część jest dostępna dla kuriera.'
            : 'Ta część jest dostępna dla administratora.'}
        </p>
      </section>
    );
  return <Outlet />;
}

export function AdminRoute() {
  return <ProtectedRoute admin />;
}
export function CourierRoute() {
  return <ProtectedRoute courier />;
}
