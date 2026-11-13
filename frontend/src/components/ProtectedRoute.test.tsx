import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import { AuthProvider } from '../contexts/AuthContext';
import { AuthSession } from '../api/auth-session';
import { ForbiddenPage } from '../pages/ForbiddenPage';
import { AdminRoute, CourierRoute, ProtectedRoute } from './ProtectedRoute';

const sessions: AuthSession[] = [];
afterEach(() => {
  cleanup();
  for (const session of sessions.splice(0)) session.dispose();
});

async function renderRoute(role?: 'CLIENT' | 'ADMIN' | 'COURIER', courier = false) {
  const client = axios.create({
    adapter: async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: {
        data: {
          accessToken: 'memory-token',
          user: {
            id: 'b9c8b471-869b-4b8f-9a63-6ac9a27c5327',
            email: 'test@example.test',
            firstName: 'Test',
            lastName: 'Testowy',
            role: role ?? 'CLIENT',
            emailVerified: false,
          },
        },
      },
    }),
  });
  const session = new AuthSession(
    client,
    axios.create({ adapter: client.defaults.adapter }),
    () => undefined,
  );
  sessions.push(session);
  await session.restore();
  if (role) await session.login({ email: 'test@example.test', password: 'test-password' });
  render(
    <MemoryRouter
      initialEntries={[courier ? '/courier' : '/admin']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <AuthProvider controller={session}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route element={courier ? <CourierRoute /> : <AdminRoute />}>
              <Route path={courier ? 'courier' : 'admin'} element={<h1>Widok chroniony</h1>} />
            </Route>
          </Route>
          <Route path="403" element={<ForbiddenPage />} />
          <Route path="login" element={<h1>Logowanie</h1>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

it('redirects an unauthenticated visitor to login', async () => {
  await renderRoute();
  expect(await screen.findByRole('heading', { name: 'Logowanie' })).toBeInTheDocument();
});
it('rejects a CLIENT from an admin route', async () => {
  await renderRoute('CLIENT');
  expect(await screen.findByRole('heading', { name: 'Brak dostępu' })).toBeInTheDocument();
  expect(screen.queryByText('Widok chroniony')).not.toBeInTheDocument();
});
it('permits an ADMIN', async () => {
  await renderRoute('ADMIN');
  expect(await screen.findByRole('heading', { name: 'Widok chroniony' })).toBeInTheDocument();
});

it.each(['CLIENT', 'ADMIN'] as const)('rejects a %s from the courier panel', async (role) => {
  await renderRoute(role, true);
  expect(await screen.findByRole('heading', { name: 'Brak dostępu' })).toBeInTheDocument();
  expect(screen.queryByText('Widok chroniony')).not.toBeInTheDocument();
});
it('permits a COURIER in the courier panel', async () => {
  await renderRoute('COURIER', true);
  expect(await screen.findByRole('heading', { name: 'Widok chroniony' })).toBeInTheDocument();
});
