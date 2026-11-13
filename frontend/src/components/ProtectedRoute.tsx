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
    return <Navigate to="/403" replace />;
  return <Outlet />;
}

export function AdminRoute() {
  return <ProtectedRoute admin />;
}
export function CourierRoute() {
  return <ProtectedRoute courier />;
}
