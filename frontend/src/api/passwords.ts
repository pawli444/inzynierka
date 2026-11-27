import axios from 'axios';
import { z } from 'zod';
import { api, apiError, authApi } from './http';

export const newPassword = z
  .string()
  .refine((value) => [...value].length >= 10, 'Hasło musi mieć co najmniej 10 znaków.')
  .refine(
    (value) => new TextEncoder().encode(value).length <= 72,
    'Hasło może mieć najwyżej 72 bajty.',
  );

export const resetPasswordSchema = z
  .object({
    password: newPassword,
    confirmPassword: z.string(),
  })
  .refine(({ password, confirmPassword }) => password === confirmPassword, {
    path: ['confirmPassword'],
    message: 'Hasła muszą być identyczne.',
  });

export async function requestPasswordReset(email: string) {
  await authApi.post('/auth/password-reset/request', { email });
}

export async function resetPassword(token: string, password: string) {
  await authApi.post('/auth/password-reset/confirm', { token, password });
}

export async function changePassword(oldPassword: string, password: string) {
  await api.patch('/users/me/password', { oldPassword, password });
}

export function passwordError(error: unknown) {
  if (axios.isAxiosError(error) && error.response?.status === 400) {
    if (error.response.data?.error?.message === 'Invalid or expired reset token')
      return 'Link jest nieprawidłowy, wygasł albo został już użyty.';
    return 'Wybierz długie, nietypowe hasło i sprawdź wpisane dane.';
  }
  return apiError(error);
}
