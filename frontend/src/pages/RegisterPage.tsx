import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '../contexts/AuthContext';
import { apiError } from '../api/http';
import { usePageTitle } from '../hooks/use-page-title';

const schema = z
  .object({
    firstName: z.string().trim().min(1, 'Podaj imię.').max(100),
    lastName: z.string().trim().min(1, 'Podaj nazwisko.').max(100),
    email: z.email('Podaj poprawny adres e-mail.').trim(),
    password: z
      .string()
      .refine((value) => [...value].length >= 10, 'Hasło musi mieć co najmniej 10 znaków.')
      .refine(
        (value) => new TextEncoder().encode(value).length <= 72,
        'Hasło jest zbyt długie (maksymalnie 72 bajty).',
      ),
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'Hasła muszą być identyczne.',
    path: ['confirmPassword'],
  });
type Values = z.infer<typeof schema>;

export function RegisterPage() {
  usePageTitle('Utwórz konto');
  const { session, user, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });
  if (user) return <Navigate to="/account" replace />;
  const submit = handleSubmit(async ({ firstName, lastName, email, password }) => {
    setError('');
    try {
      await session.register({ firstName, lastName, email, password });
      navigate('/login', {
        replace: true,
        state: { registered: true, from: location.state?.from },
      });
    } catch (failure) {
      setError(apiError(failure, 'Sprawdź dane i użyj długiego, niepopularnego hasła.'));
    }
  });
  return (
    <section className="registration-page">
      <span className="eyebrow">Twój pierwszy krok</span>
      <h1>
        Zrób miejsce
        <br />
        na dobry plan.
      </h1>
      <p className="auth-description">
        Masz już konto?{' '}
        <Link to="/login" state={{ from: location.state?.from }} className="text-link">
          Zaloguj się
        </Link>
      </p>
      <form onSubmit={submit} noValidate>
        <div className="form-row">
          {(
            [
              { name: 'firstName', label: 'Imię', autoComplete: 'given-name' },
              { name: 'lastName', label: 'Nazwisko', autoComplete: 'family-name' },
            ] as const
          ).map(({ name, label, autoComplete }) => (
            <div className="form-field" key={name}>
              <label htmlFor={name}>{label}</label>
              <input
                id={name}
                autoComplete={autoComplete}
                aria-invalid={!!errors[name]}
                aria-describedby={errors[name] ? `${name}-error` : undefined}
                {...register(name)}
              />
              {errors[name] && (
                <p className="field-error" id={`${name}-error`}>
                  {errors[name]?.message}
                </p>
              )}
            </div>
          ))}
        </div>
        {(
          [
            { name: 'email', label: 'Adres e-mail', type: 'email', autoComplete: 'email' },
            { name: 'password', label: 'Hasło', type: 'password', autoComplete: 'new-password' },
            {
              name: 'confirmPassword',
              label: 'Powtórz hasło',
              type: 'password',
              autoComplete: 'new-password',
            },
          ] as const
        ).map(({ name, label, type, autoComplete }) => (
          <div className="form-field" key={name}>
            <label htmlFor={name}>{label}</label>
            <input
              id={name}
              type={type}
              autoComplete={autoComplete}
              aria-invalid={!!errors[name]}
              aria-describedby={
                errors[name] ? `${name}-error` : name === 'password' ? 'password-hint' : undefined
              }
              {...register(name)}
            />
            {name === 'password' && (
              <p className="input-hint" id="password-hint">
                Co najmniej 10 znaków. Wybierz długie hasło, którego nie używasz nigdzie indziej.
              </p>
            )}
            {errors[name] && (
              <p className="field-error" id={`${name}-error`}>
                {errors[name]?.message}
              </p>
            )}
          </div>
        ))}
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        <button
          className="button primary w-full"
          type="submit"
          disabled={isSubmitting || status === 'loading'}
        >
          {isSubmitting ? 'Tworzymy konto…' : 'Utwórz konto'}
        </button>
      </form>
    </section>
  );
}
