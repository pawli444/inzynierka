import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookOpen, CalendarDays, Trash2 } from 'lucide-react';
import {
  getCurrentPlan,
  getSavedPlans,
  removeMealDraft,
  savedPeriodKey,
  type MealPlan,
} from '../api/meal-plans';
import { apiError } from '../api/http';
import { pln } from '../api/meals';
import { CustomerEmpty, CustomerPage, CustomerStatus } from '../components/CustomerPage';
import { ListSkeleton } from '../components/ListSkeleton';
import { ModalDialog } from '../components/ModalDialog';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const statusLabels: Record<MealPlan['status'], string> = {
  DRAFT: 'Szkic',
  ACCEPTED: 'Zaakceptowany',
  ORDERED: 'Zamówiony',
  ARCHIVED: 'Archiwalny',
};
const date = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeZone: 'UTC' });
const calories = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 });

function weekRange(start: string) {
  const first = new Date(start);
  const last = new Date(start);
  last.setUTCDate(last.getUTCDate() + 6);
  return date.formatRange(first, last);
}

export function SavedMealPlansPage() {
  usePageTitle('Zapisane jadłospisy');
  const { user } = useAuth();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{ id: string; weekStart: string }>();
  const [removed, setRemoved] = useState(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (removed) feedback.current?.focus();
  }, [removed]);
  const key = ['saved-meal-plans', user?.id];
  const current = useQuery({
    queryKey: ['current-meal-plan', user?.id],
    queryFn: ({ signal }) => getCurrentPlan(signal),
  });
  const saved = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => getSavedPlans(page, signal),
    staleTime: 0,
  });
  const remove = useMutation({
    mutationFn: removeMealDraft,
    onSuccess: async (_data, id) => {
      const sessionKey = savedPeriodKey(user?.id);
      const period = new URLSearchParams(sessionStorage.getItem(sessionKey) ?? '');
      if (period.get('weeks')?.split(',').includes(id)) sessionStorage.removeItem(sessionKey);
      client.removeQueries({ queryKey: ['meal-plan', user?.id, id] });
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['draft-meal-plans', user?.id] }),
        client.invalidateQueries({ queryKey: ['current-meal-plan', user?.id] }),
      ]);
      if (page > 1 && saved.data?.items.length === 1) setPage(page - 1);
      setSelected(undefined);
      setRemoved(true);
    },
  });
  const close = () => {
    setSelected(undefined);
    remove.reset();
  };
  return (
    <CustomerPage
      title="Zapisane jadłospisy"
      description="Wróć do szkicu lub sprawdź plan z wybranego tygodnia."
      icon={BookOpen}
      back={{ to: '/meal-plan', label: 'Wróć do planowania' }}
    >
      <section className="customer-current-plan" aria-labelledby="current-plan-heading">
        <div className="customer-card-top">
          <h2 id="current-plan-heading">Bieżący jadłospis</h2>
          {current.data && (
            <CustomerStatus tone="positive">{statusLabels[current.data.status]}</CustomerStatus>
          )}
        </div>
        {current.isPending && <ListSkeleton label="Wczytuję bieżący plan…" rows={1} />}
        {current.isError && (
          <p className="error-message" role="alert">
            Nie udało się wczytać bieżącego planu.{' '}
            <button className="text-link" type="button" onClick={() => void current.refetch()}>
              Ponów
            </button>
          </p>
        )}
        {current.data === null && (
          <p className="account-muted">
            Na dziś nie masz zaakceptowanego ani zamówionego jadłospisu.
          </p>
        )}
        {current.data && (
          <>
            <p className="customer-plan-range">
              <CalendarDays size={18} aria-hidden="true" />
              {weekRange(current.data.weekStart)}
            </p>
            <dl className="customer-facts">
              <div>
                <dt>Cel dzienny</dt>
                <dd>{calories.format(current.data.targetCalories)} kcal</dd>
              </div>
              <div>
                <dt>Wartość jadłospisu</dt>
                <dd>{pln(current.data.totalCostPln)}</dd>
              </div>
            </dl>
            <Link className="button primary self-start" to={`/meal-plan?id=${current.data.id}`}>
              Otwórz bieżący plan <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </>
        )}
      </section>
      <div className="customer-list-heading">
        <h2>Historia planów</h2>
        {!!saved.data?.total && (
          <Link className="text-link customer-action" to="/meal-plan">
            Zaplanuj nowy termin
          </Link>
        )}
      </div>
      {removed && (
        <p ref={feedback} tabIndex={-1} className="success-message" role="status">
          Szkic został usunięty.
        </p>
      )}
      {saved.isPending && <ListSkeleton label="Wczytuję zapisane jadłospisy…" />}
      {saved.isError && (
        <p className="error-message" role="alert">
          Nie udało się wczytać listy.{' '}
          <button className="text-link" type="button" onClick={() => void saved.refetch()}>
            Ponów
          </button>
        </p>
      )}
      {saved.data?.items.length === 0 && (
        <CustomerEmpty
          title={page === 1 ? 'Nie masz zapisanych jadłospisów' : 'Brak jadłospisów na tej stronie'}
          icon={BookOpen}
        >
          {page === 1 && (
            <Link className="button primary" to="/meal-plan">
              Zaplanuj pierwszy jadłospis
            </Link>
          )}
        </CustomerEmpty>
      )}
      {!!saved.data?.items.length && (
        <ul className="customer-cards customer-cards-grid">
          {saved.data.items.map((plan) => (
            <li key={plan.id} className="customer-card">
              <div className="customer-card-top">
                <h3 className="customer-plan-range">
                  <CalendarDays size={18} aria-hidden="true" />
                  {weekRange(plan.weekStart)}
                </h3>
                <CustomerStatus
                  tone={
                    plan.status === 'DRAFT'
                      ? 'pending'
                      : plan.status === 'ARCHIVED'
                        ? 'neutral'
                        : 'positive'
                  }
                >
                  {statusLabels[plan.status]}
                </CustomerStatus>
              </div>
              <div className="customer-card-actions">
                <Link className="text-link customer-action" to={`/meal-plan?id=${plan.id}`}>
                  {plan.status === 'DRAFT' ? 'Otwórz szkic' : 'Zobacz jadłospis'}{' '}
                  <ArrowRight size={16} aria-hidden="true" />
                  <span className="sr-only">od {date.format(new Date(plan.weekStart))}</span>
                </Link>
                {plan.status === 'DRAFT' && (
                  <button
                    className="customer-action text-link"
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => {
                      remove.reset();
                      setRemoved(false);
                      setSelected(plan);
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" /> Usuń szkic
                    <span className="sr-only">od {date.format(new Date(plan.weekStart))}</span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {saved.data && (page > 1 || saved.data.total > saved.data.limit) && (
        <nav className="menu-pagination" aria-label="Strony historii planów">
          <button
            className="button secondary"
            type="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Poprzednia
          </button>
          <span>Strona {page}</span>
          <button
            className="button secondary"
            type="button"
            disabled={page * saved.data.limit >= saved.data.total}
            onClick={() => setPage(page + 1)}
          >
            Następna
          </button>
        </nav>
      )}
      {selected && (
        <ModalDialog titleId="delete-plan-title" close={close} busy={remove.isPending}>
          <h2 id="delete-plan-title">Usunąć szkic jadłospisu?</h2>
          <p>Szkic od {date.format(new Date(selected.weekStart))} zostanie trwale usunięty.</p>
          {remove.isError && (
            <p role="alert" className="error-message">
              {apiError(remove.error)}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              className="button secondary"
              type="button"
              onClick={close}
              disabled={remove.isPending}
            >
              Zachowaj szkic
            </button>
            <button
              className="button primary"
              type="button"
              disabled={remove.isPending}
              onClick={() => remove.mutate(selected.id)}
            >
              Usuń szkic
            </button>
          </div>
        </ModalDialog>
      )}
    </CustomerPage>
  );
}
