import { useState } from 'react';
import { X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { changePassword, passwordError, resetPasswordSchema } from '../api/passwords';
import { useAuth } from '../contexts/AuthContext';
import { PasswordField } from './PasswordFields';
import { ModalDialog } from './ModalDialog';

const schema = resetPasswordSchema.safeExtend({
  oldPassword: z.string().min(1, 'Podaj obecne hasło.').max(100),
});

export function ChangePasswordForm({ close }: { close: () => void }) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
  });
  const submit = handleSubmit(async ({ oldPassword, password }) => {
    setError('');
    try {
      await changePassword(oldPassword, password);
      const logout = session.logout();
      navigate('/login', { replace: true, state: { passwordChanged: true } });
      await logout.catch(() => undefined);
    } catch (failure) {
      setError(passwordError(failure));
    }
  });
  return (
    <ModalDialog titleId="change-password-title" close={close} busy={isSubmitting}>
      <h2 id="change-password-title">Zmień hasło</h2>
      <p className="account-muted mb-5">Po zmianie hasła zalogujesz się ponownie.</p>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={isSubmitting}>
          <PasswordField
            id="current-password"
            label="Obecne hasło"
            current
            registration={register('oldPassword')}
            error={errors.oldPassword}
          />
          <PasswordField
            id="updated-password"
            label="Nowe hasło"
            registration={register('password')}
            error={errors.password}
          />
          <PasswordField
            id="updated-confirmation"
            label="Powtórz nowe hasło"
            registration={register('confirmPassword')}
            error={errors.confirmPassword}
          />
        </fieldset>
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button
            type="button"
            className="button secondary"
            disabled={isSubmitting}
            onClick={close}
          >
            Anuluj
          </button>
          <button type="submit" className="button primary" disabled={isSubmitting}>
            {isSubmitting ? 'Zapisuję hasło…' : 'Zapisz hasło'}
          </button>
        </div>
      </form>
      <button
        type="button"
        className="meal-dialog-close account-dialog-close"
        aria-label="Zamknij zmianę hasła"
        disabled={isSubmitting}
        onClick={close}
      >
        <X size={20} aria-hidden="true" />
      </button>
    </ModalDialog>
  );
}
