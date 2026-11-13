import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Layout } from './Layout';
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ status: 'anonymous', user: null, session: { logout: vi.fn() } }),
}));
afterEach(cleanup);
function mount() {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<h1>Początek</h1>} />
          <Route path="menu" element={<h1>Katalog</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  return userEvent.setup();
}
it('opens the mobile navigation and returns focus to the toggle on Escape', async () => {
  const user = mount();
  const toggle = screen.getByRole('button', { name: 'Otwórz menu' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await user.keyboard('{Escape}');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).toHaveFocus();
});
it('closes navigation after a route change and focuses the main landmark', async () => {
  const user = mount();
  await user.click(screen.getByRole('button', { name: 'Otwórz menu' }));
  await user.click(screen.getByRole('link', { name: 'Menu' }));
  expect(await screen.findByRole('heading', { name: 'Katalog' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Otwórz menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(screen.getByRole('main')).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Przejdź do treści' })).toHaveAttribute('href', '#main');
});
