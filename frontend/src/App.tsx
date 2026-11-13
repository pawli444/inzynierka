import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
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
          <Route path="admin/orders/status" element={<AdminOrderStatusPage />} />
          <Route path="admin/routes" element={<AdminRoutesPage />} />
        </Route>
        <Route element={<CourierRoute />}>
          <Route path="courier/route" element={<CourierRoutePage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
