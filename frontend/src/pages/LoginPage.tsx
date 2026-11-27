import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, Leaf } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiError } from '../api/http';
import { usePageTitle } from '../hooks/use-page-title';

const schema = z.object({
  email: z.email('Podaj poprawny adres e-mail.').trim(),
  password: z.string().min(1, 'Podaj hasło.'),
});
type Values = z.infer<typeof schema>;

export function LoginPage() {
  usePageTitle('Zaloguj się');
  const { session, user, status } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });
  const from: unknown = location.state?.from;
  const destination =
    typeof from === 'string' &&
    from.startsWith('/') &&
    !from.startsWith('//') &&
    !from.startsWith('/login') &&
    !from.startsWith('/register')
      ? from
      : '/account';
  if (user) return <Navigate to={destination} replace />;
  const submit = handleSubmit(async (values) => {
    setError('');
    try {
      await session.login(values);
      navigate(destination, { replace: true });
    } catch (failure) {
      setError(apiError(failure));
    }
  });
  return (
    <section className="auth-page">
      <div className="auth-intro">
        <span className="eyebrow">
          <Leaf size={15} aria-hidden="true" /> Dobrze Cię widzieć
        </span>
        <h1>
          Wróć do
          <br />
          swojego rytmu.
        </h1>
        <p>Twój plan, cele i posiłki - w jednym miejscu.</p>
        <div className="auth-decoration" aria-hidden="true">
          <Leaf size={160} strokeWidth={0.65} />
        </div>
      </div>
      <div className="auth-panel">
        <h2>Zaloguj się</h2>
        <p className="auth-description">
          Nie masz konta?{' '}
          <Link className="text-link" to="/register" state={{ from: destination }}>
            Załóż je tutaj
          </Link>
        </p>
        {location.state?.registered && (
          <p className="success-message" role="status">
            Konto zostało utworzone. Możesz się zalogować.
          </p>
        )}
        {location.state?.passwordChanged && (
          <p className="success-message" role="status">
            Hasło zostało zmienione. Zaloguj się ponownie.
          </p>
        )}
        <form onSubmit={submit} noValidate>
          <div className="form-field">
            <label htmlFor="email">Adres e-mail</label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'email-error' : undefined}
              {...register('email')}
            />
            {errors.email && (
              <p id="email-error" className="field-error">
                {errors.email.message}
              </p>
            )}
          </div>
          <div className="form-field">
            <label htmlFor="password">Hasło</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              aria-invalid={!!errors.password}
              aria-describedby={errors.password ? 'password-error' : undefined}
              {...register('password')}
            />
            {errors.password && (
              <p id="password-error" className="field-error">
                {errors.password.message}
              </p>
            )}
          </div>
          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
          <button
            className="button primary w-full"
            disabled={isSubmitting || status === 'loading'}
            type="submit"
          >
            {isSubmitting || status === 'loading' ? 'Chwila…' : 'Zaloguj się'}
            <ArrowRight size={18} aria-hidden="true" />
          </button>
        </form>
        <Link className="text-link mt-4 inline-block" to="/forgot-password">
          Nie pamiętam hasła
        </Link>
        <p className="auth-footnote">
          Twoje dane pomagają dopasować plan do Ciebie. Hasło zachowaj tylko dla siebie.
        </p>
      </div>
    </section>
  );
}
