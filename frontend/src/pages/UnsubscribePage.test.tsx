import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi } from 'vitest';
import { authApi } from '../api/http';
import { UnsubscribePage } from './UnsubscribePage';

it('only submits unsubscribe after a person confirms the action', async () => {
  const send = vi
    .spyOn(authApi, 'post')
    .mockResolvedValue({ data: { data: { unsubscribed: true } } });
  try {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/notification-preferences/unsubscribe#token=example']}>
          <UnsubscribePage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const button = screen.getByRole('button', { name: 'Wypisz mnie' });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText('Wiadomości o nowościach zostały wyłączone.');
    expect(send).toHaveBeenCalledExactlyOnceWith('/notifications/unsubscribe', {
      token: 'example',
    });
  } finally {
    send.mockRestore();
  }
});
