import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { apiError } from '../api/http';
import {
  passwordError,
  requestPasswordReset,
  resetPassword,
  resetPasswordSchema,
} from '../api/passwords';
import { PasswordField } from '../components/PasswordFields';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const recoverySchema = z.object({
  email: z.string().trim().max(254).pipe(z.email('Podaj poprawny adres e-mail.')),
});

export function PasswordRecoveryPage() {
  usePageTitle('Odzyskaj hasło');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof recoverySchema>>({
    resolver: zodResolver(recoverySchema),
  });
  const submit = handleSubmit(async ({ email }) => {
    setError('');
    try {
      await requestPasswordReset(email);
      setSent(true);
    } catch (failure) {
      setError(apiError(failure));
    }
  });
  return (
    <section className="reading-page">
      <h1>Odzyskaj hasło</h1>
      <div className="auth-panel max-w-lg">
        {sent ? (
          <p role="status">
            Jeśli konto istnieje, wyślemy link do zmiany hasła. Sprawdź swoją pocztę.
          </p>
        ) : (
          <form onSubmit={submit} noValidate>
            <div className="form-field">
              <label htmlFor="recovery-email">Adres e-mail</label>
              <input
                id="recovery-email"
                type="email"
                autoComplete="email"
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? 'recovery-email-error' : undefined}
                {...register('email')}
              />
              {errors.email && (
                <p id="recovery-email-error" className="field-error">
                  {errors.email.message}
                </p>
              )}
            </div>
            {error && (
              <p role="alert" className="error-message">
                {error}
              </p>
            )}
            <button type="submit" className="button primary" disabled={isSubmitting}>
              Wyślij link
            </button>
          </form>
        )}
        <Link className="text-link mt-4 inline-block" to="/login">
          Wróć do logowania
        </Link>
      </div>
    </section>
  );
}

export function ResetPasswordPage() {
  usePageTitle('Ustaw nowe hasło');
  const token = new URLSearchParams(useLocation().hash.slice(1)).get('token');
  const valid = !!token && /^[\da-f]{64}$/i.test(token);
  const navigate = useNavigate();
  const { session, user } = useAuth();
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof resetPasswordSchema>>({
    resolver: zodResolver(resetPasswordSchema),
  });
  const submit = handleSubmit(async ({ password }) => {
    if (!valid) return;
    setError('');
    try {
      await resetPassword(token, password);
      if (user) await session.logout().catch(() => undefined);
      navigate('/login', { replace: true, state: { passwordChanged: true } });
    } catch (failure) {
      setError(passwordError(failure));
    }
  });
  return (
    <section className="reading-page">
      <h1>Ustaw nowe hasło</h1>
      <div className="auth-panel max-w-lg">
        {valid ? (
          <form onSubmit={submit} noValidate>
            <PasswordField
              id="reset-password"
              label="Nowe hasło"
              registration={register('password')}
              error={errors.password}
            />
            <PasswordField
              id="reset-confirmation"
              label="Powtórz nowe hasło"
              registration={register('confirmPassword')}
              error={errors.confirmPassword}
            />
            {error && (
              <p role="alert" className="error-message">
                {error}
              </p>
            )}
            <button type="submit" className="button primary" disabled={isSubmitting}>
              Zapisz nowe hasło
            </button>
          </form>
        ) : (
          <p role="alert">Ten link jest nieprawidłowy.</p>
        )}
        <Link className="text-link mt-4 inline-block" to="/forgot-password" replace>
          Poproś o nowy link
        </Link>
      </div>
    </section>
  );
}
