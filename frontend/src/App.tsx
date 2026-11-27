import { lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ForbiddenPage } from './pages/ForbiddenPage';
import { HomePage } from './pages/HomePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProtectedRoute, AdminRoute, CourierRoute } from './components/ProtectedRoute';

const AdminLayout = lazy(() =>
  import('./components/AdminLayout').then((module) => ({ default: module.AdminLayout })),
);
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((module) => ({ default: module.AccountPage })),
);
const AdminOrderStatusPage = lazy(() =>
  import('./pages/AdminOrderStatusPage').then((module) => ({
    default: module.AdminOrderStatusPage,
  })),
);
const AdminRoutesPage = lazy(() =>
  import('./pages/AdminRoutesPage').then((module) => ({ default: module.AdminRoutesPage })),
);
const AdminBenchmarksPage = lazy(() => import('./pages/AdminBenchmarksPage'));
const AdminDiscountsPage = lazy(() =>
  import('./pages/AdminDiscountsPage').then((m) => ({ default: m.AdminDiscountsPage })),
);
const AdminUsersPage = lazy(() =>
  import('./pages/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage })),
);
const AdminNotificationsPage = lazy(() =>
  import('./pages/AdminNotificationsPage').then((m) => ({ default: m.AdminNotificationsPage })),
);
const CheckoutPage = lazy(() =>
  import('./pages/CheckoutPage').then((module) => ({ default: module.CheckoutPage })),
);
const CalorieCalculatorPage = lazy(() => import('./pages/CalorieCalculatorPage'));
const CourierRoutePage = lazy(() =>
  import('./pages/CourierRoutePage').then((module) => ({ default: module.CourierRoutePage })),
);
const DeliveriesPage = lazy(() =>
  import('./pages/DeliveriesPage').then((module) => ({ default: module.DeliveriesPage })),
);
const HowItWorksPage = lazy(() =>
  import('./pages/HowItWorksPage').then((module) => ({ default: module.HowItWorksPage })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);
const MealPlanPage = lazy(() =>
  import('./pages/MealPlanPage').then((module) => ({ default: module.MealPlanPage })),
);
const ManualMealPlanPage = lazy(() =>
  import('./pages/ManualMealPlanPage').then((m) => ({ default: m.ManualMealPlanPage })),
);
const MealSetPage = lazy(() =>
  import('./pages/MealSetPage').then((m) => ({ default: m.MealSetPage })),
);
const MenuPage = lazy(() =>
  import('./pages/MenuPage').then((module) => ({ default: module.MenuPage })),
);
const PaymentReturnPage = lazy(() =>
  import('./pages/PaymentReturnPage').then((module) => ({ default: module.PaymentReturnPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((module) => ({ default: module.RegisterPage })),
);
const UnsubscribePage = lazy(() =>
  import('./pages/UnsubscribePage').then((module) => ({ default: module.UnsubscribePage })),
);
const OrdersPage = lazy(() =>
  import('./pages/OrdersPage').then((module) => ({ default: module.OrdersPage })),
);
const OrderDetailsPage = lazy(() =>
  import('./pages/OrdersPage').then((module) => ({ default: module.OrderDetailsPage })),
);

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
const PasswordRecoveryPage = lazy(() =>
  import('./pages/PasswordRecoveryPage').then((m) => ({ default: m.PasswordRecoveryPage })),
);
const ResetPasswordPage = lazy(() =>
  import('./pages/PasswordRecoveryPage').then((m) => ({ default: m.ResetPasswordPage })),
);
const SavedMealPlansPage = lazy(() =>
  import('./pages/SavedMealPlansPage').then((m) => ({ default: m.SavedMealPlansPage })),
);
const PaymentsPage = lazy(() =>
  import('./pages/CustomerBillingPages').then((m) => ({ default: m.PaymentsPage })),
);
const SubscriptionsPage = lazy(() =>
  import('./pages/CustomerBillingPages').then((m) => ({ default: m.SubscriptionsPage })),
);

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="how-it-works" element={<HowItWorksPage />} />
        <Route path="calculator" element={<CalorieCalculatorPage />} />
        <Route path="menu" element={<MenuPage />} />
        <Route path="zestawy/:slug" element={<MealSetPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="forgot-password" element={<PasswordRecoveryPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="notification-preferences/unsubscribe" element={<UnsubscribePage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="account" element={<AccountPage />} />
          <Route path="account/payments" element={<PaymentsPage />} />
          <Route path="advisor" element={<AdvisorPage />} />
          <Route path="meal-plan" element={<MealPlanPage />} />
          <Route path="meal-plan/manual" element={<ManualMealPlanPage />} />
          <Route path="meal-plan/saved" element={<SavedMealPlansPage />} />
          <Route path="checkout" element={<CheckoutPage />} />
          <Route path="orders/success" element={<PaymentReturnPage />} />
          <Route path="orders/cancel" element={<PaymentReturnPage cancelledReturn />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="deliveries" element={<DeliveriesPage />} />
          <Route path="orders/:id" element={<OrderDetailsPage />} />
          <Route path="profile" element={<NutritionProfilePage />} />
          <Route element={<ProtectedRoute clientOnly />}>
            <Route path="account/subscriptions" element={<SubscriptionsPage />} />
          </Route>
        </Route>
        <Route element={<AdminRoute />}>
          <Route element={<AdminLayout />}>
            <Route path="admin" element={<Navigate to="/admin/menu" replace />} />
            <Route path="admin/menu" element={<AdminMenuPage />} />
            <Route path="admin/menu/import" element={<AdminMenuImportPage />} />
            <Route path="admin/orders/status" element={<AdminOrderStatusPage />} />
            <Route path="admin/orders/discounts" element={<AdminDiscountsPage />} />
            <Route path="admin/users" element={<AdminUsersPage />} />
            <Route path="admin/notifications" element={<AdminNotificationsPage />} />
            <Route path="admin/routes" element={<AdminRoutesPage />} />
            <Route path="admin/benchmarks" element={<AdminBenchmarksPage />} />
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
