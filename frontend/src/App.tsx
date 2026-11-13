import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from './components/AdminLayout';
import { Layout } from './components/Layout';
import { ForbiddenPage } from './pages/ForbiddenPage';
import { HomePage } from './pages/HomePage';
import { HowItWorksPage } from './pages/HowItWorksPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { AccountPage } from './pages/AccountPage';
import { ProtectedRoute, AdminRoute, CourierRoute } from './components/ProtectedRoute';
import { CourierRoutePage } from './pages/CourierRoutePage';
import { AdminRoutesPage } from './pages/AdminRoutesPage';
import { AdminOrderStatusPage } from './pages/AdminOrderStatusPage';
import { MenuPage } from './pages/MenuPage';
import { MealPlanPage } from './pages/MealPlanPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { PaymentReturnPage } from './pages/PaymentReturnPage';
import { OrdersPage, OrderDetailsPage } from './pages/OrdersPage';
import { lazy, Suspense } from 'react';
const NutritionProfilePage = lazy(() =>
  import('./pages/NutritionProfilePage').then((module) => ({
    default: module.NutritionProfilePage,
  })),
);

const AdminMenuPage = lazy(() =>
  import('./pages/AdminMenuPage').then((m) => ({ default: m.AdminMenuPage })),
);
const AdminMenuImportPage = lazy(() =>
  import('./pages/AdminMenuImportPage').then((m) => ({ default: m.AdminMenuImportPage })),
);

const AdvisorPage = lazy(() =>
  import('./pages/AdvisorPage').then((m) => ({ default: m.AdvisorPage })),
);

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="how-it-works" element={<HowItWorksPage />} />
        <Route path="menu" element={<MenuPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="account" element={<AccountPage />} />
          <Route
            path="advisor"
            element={
              <Suspense fallback={<p role="status">Wczytuję doradcę…</p>}>
                <AdvisorPage />
              </Suspense>
            }
          />
          <Route path="meal-plan" element={<MealPlanPage />} />
          <Route path="checkout" element={<CheckoutPage />} />
          <Route path="orders/success" element={<PaymentReturnPage />} />
          <Route path="orders/cancel" element={<PaymentReturnPage cancelledReturn />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="orders/:id" element={<OrderDetailsPage />} />
          <Route
            path="profile"
            element={
              <Suspense fallback={<p role="status">Wczytuję kreator…</p>}>
                <NutritionProfilePage />
              </Suspense>
            }
          />
        </Route>
        <Route element={<AdminRoute />}>
          <Route element={<AdminLayout />}>
            <Route path="admin" element={<Navigate to="/admin/menu" replace />} />
            <Route
              path="admin/menu"
              element={
                <Suspense fallback={<p role="status">Wczytuję katalog…</p>}>
                  <AdminMenuPage />
                </Suspense>
              }
            />
            <Route
              path="admin/menu/import"
              element={
                <Suspense fallback={<p role="status">Wczytuję import…</p>}>
                  <AdminMenuImportPage />
                </Suspense>
              }
            />
            <Route path="admin/orders/status" element={<AdminOrderStatusPage />} />
            <Route path="admin/routes" element={<AdminRoutesPage />} />
          </Route>
        </Route>
        <Route element={<CourierRoute />}>
          <Route path="courier/route" element={<CourierRoutePage />} />
        </Route>
        <Route path="403" element={<ForbiddenPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
