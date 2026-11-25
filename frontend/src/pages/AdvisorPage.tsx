import { ListSkeleton } from '../components/ListSkeleton';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import {
  advisorError,
  createConversation,
  getAiDisclosure,
  getConversations,
  getConversation,
  sendAdvisorMessage,
  type ConversationDetail,
} from '../api/advisor';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(value),
  );
const suggestions = [
  'Dlaczego mam jeść tyle białka?',
  'Czym zastąpić nabiał w posiłkach?',
  'Jaką rolę pełni błonnik w diecie?',
];
function NewConversation({
  mealPlanId,
  invalid,
  opened,
}: {
  mealPlanId?: string;
  invalid: boolean;
  opened: (id: string) => void;
}) {
  const { user } = useAuth(),
    client = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  const disclosure = useQuery({
    queryKey: ['ai-disclosure', user?.id],
    queryFn: ({ signal }) => getAiDisclosure(signal),
    retry: false,
  });
  const create = useMutation({
    mutationFn: createConversation,
    onSuccess: async (data) => {
      opened(data.id);
      await client.invalidateQueries({ queryKey: ['ai-conversations', user?.id] });
    },
  });
  return (
    <div className="order-panel">
      <h2>Zacznij nową rozmowę</h2>
      {mealPlanId && <p>Rozmowa uwzględni podsumowanie wybranego jadłospisu.</p>}
      {invalid && (
        <p className="error-message" role="alert">
          Link do jadłospisu jest niepoprawny. Przejdź do jadłospisu i otwórz doradcę ponownie.
        </p>
      )}
      {disclosure.isPending && <p role="status">Wczytuję informację o przetwarzaniu wiadomości…</p>}
      {disclosure.data && (
        <>
          <p className="ai-disclosure">{disclosure.data.text}</p>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={accepted}
              disabled={create.isPending}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            Akceptuję przekazanie wiadomości i kontekstu żywieniowego do Groq.
          </label>
        </>
      )}
      <button
        className="button primary"
        disabled={
          !accepted || !disclosure.data || disclosure.isError || create.isPending || invalid
        }
        onClick={() =>
          create.mutate({ externalProcessingAccepted: true, ...(mealPlanId ? { mealPlanId } : {}) })
        }
      >
        {create.isPending ? 'Otwieram…' : 'Rozpocznij rozmowę'}
      </button>
      {(disclosure.isError || create.isError) && (
        <p role="alert" className="error-message">
          {advisorError(disclosure.error ?? create.error)}{' '}
          <button className="text-link" onClick={() => void disclosure.refetch()}>
            Odśwież informację
          </button>
        </p>
      )}
    </div>
  );
}
function ConversationPanel({ id }: { id: string }) {
  const { user } = useAuth(),
    client = useQueryClient();
  const [draft, setDraft] = useState('');
  const [partialReply, setPartialReply] = useState('');
  const key = ['ai-conversation', user?.id, id];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getConversation(id, signal),
    retry: false,
    staleTime: 0,
  });
  const send = useMutation({
    mutationFn: sendAdvisorMessage,
    onSettled: () => setPartialReply(''),
    onSuccess: async (message) => {
      setPartialReply('');
      // The server response is authoritative; no invented assistant reply or optimistic user text.
      client.setQueryData<ConversationDetail>(key, (current) =>
        current
          ? {
              ...current,
              messages: current.messages.some((item) => item.id === message.id)
                ? current.messages
                : [...current.messages, message],
            }
          : current,
      );
      setDraft('');
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const ready = !!query.data && !query.isError && !query.isFetching && !send.isPending;
  const submit = () => {
    if (ready && draft.trim() && draft.trim().length <= 2000)
      send.mutate({
        id,
        content: draft.trim(),
        onDelta: (text) => setPartialReply((current) => current + text),
      });
  };
  return (
    <div className="order-panel advisor-conversation">
      <div className="advisor-heading">
        <h2>Rozmowa</h2>
        <button
          className="button secondary"
          disabled={query.isFetching || send.isPending}
          onClick={() => void query.refetch()}
        >
          Odśwież historię
        </button>
      </div>
      {query.isPending && <ListSkeleton label="Wczytuję wiadomości…" />}
      {query.isError && (
        <p className="error-message" role="alert">
          {advisorError(query.error)}
        </p>
      )}
      {query.data && !query.isError && (
        <>
          <p className="input-hint">
            {query.data.mealPlanId
              ? 'Z kontekstem wybranego jadłospisu.'
              : 'Z kontekstem Twojego profilu żywieniowego.'}{' '}
            Widoczne jest do 100 ostatnich wiadomości.
          </p>
          {!query.data.messages.length && (
            <p>Zadaj pierwsze pytanie o żywienie lub swój jadłospis.</p>
          )}
          <ol
            className="advisor-messages"
            aria-label="Wiadomości rozmowy"
            aria-live="polite"
            aria-relevant="additions"
          >
            {query.data.messages.map((message) => (
              <li
                key={message.id}
                className={message.role === 'USER' ? 'advisor-user' : 'advisor-assistant'}
              >
                <div>
                  <strong>{message.role === 'USER' ? 'Ty' : 'Doradca AI'}</strong>
                  <time dateTime={message.createdAt}>{dateLabel(message.createdAt)}</time>
                </div>
                <p>{message.content}</p>
              </li>
            ))}
            {send.isPending && partialReply && (
              <li className="advisor-assistant" aria-hidden="true">
                <div>
                  <strong>Doradca AI</strong>
                </div>
                <p>{partialReply}</p>
              </li>
            )}
          </ol>
          {!query.data.messages.length && (
            <div className="advisor-suggestions" aria-label="Propozycje pytań">
              {suggestions.map((text) => (
                <button
                  key={text}
                  className="button secondary"
                  disabled={!ready}
                  onClick={() => setDraft(text)}
                >
                  {text}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="form-field">
          <label htmlFor="advisor-message">Twoja wiadomość</label>
          <textarea
            id="advisor-message"
            rows={4}
            maxLength={2000}
            disabled={!ready}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-describedby="advisor-length"
          />
        </div>
        <p id="advisor-length" className="input-hint">
          {draft.length}/2000 znaków. Nie podawaj danych osobowych ani dokumentacji medycznej.
        </p>
        <button className="button primary" disabled={!ready || !draft.trim()}>
          {send.isPending ? 'Czekam na odpowiedź…' : 'Wyślij wiadomość'}
        </button>
      </form>
      {send.isPending && (
        <p className="advisor-wait" role="status">
          Doradca przygotowuje odpowiedź. Może to potrwać kilkanaście sekund…
        </p>
      )}
      {send.isError && (
        <div className="error-message" role="alert">
          <p>{advisorError(send.error)}</p>
          <Link className="text-link" to="/profile">
            Profil żywieniowy
          </Link>
        </div>
      )}
    </div>
  );
}
export function AdvisorPage() {
  usePageTitle('Doradca AI');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const selected = params.get('conversation'),
    plan = params.get('mealPlanId');
  const conversationId = z.uuid().safeParse(selected),
    planId = z.uuid().safeParse(plan);
  const history = useQuery({
    queryKey: ['ai-conversations', user?.id],
    queryFn: ({ signal }) => getConversations(signal),
    retry: false,
  });
  return (
    <section className="advisor-page">
      <span className="eyebrow">Wyjaśnienia i pytania</span>
      <h1>Doradca AI</h1>
      <p className="ai-disclaimer">
        Odpowiedzi AI mają charakter informacyjny i mogą zawierać błędy. Nie zastępują porady
        lekarskiej ani konsultacji z dietetykiem.
      </p>
      <p>
        Doradca wyjaśnia żywienie i cele. Zmianę jadłospisu wykonaj na stronie{' '}
        <Link className="text-link" to="/meal-plan">
          Jadłospis
        </Link>
        .
      </p>
      <div className="advisor-shell">
        <aside className="order-panel">
          <h2>Historia rozmów</h2>
          <button className="button secondary" onClick={() => setParams({})}>
            Nowa rozmowa
          </button>
          {history.isPending && <ListSkeleton label="Wczytuję historię…" rows={2} />}
          {history.isError && (
            <p role="alert" className="error-message">
              {advisorError(history.error)}{' '}
              <button className="text-link" onClick={() => void history.refetch()}>
                Odśwież listę
              </button>
            </p>
          )}
          {history.data && !history.data.length && <p>Nie masz jeszcze zapisanych rozmów.</p>}
          <ul>
            {history.data?.map((conversation) => (
              <li key={conversation.id}>
                <button
                  className="text-link"
                  aria-current={selected === conversation.id ? 'page' : undefined}
                  onClick={() => setParams({ conversation: conversation.id })}
                >
                  Rozmowa {dateLabel(conversation.createdAt)} · {conversation.id.slice(-4)}
                </button>
              </li>
            ))}
          </ul>
          <p className="input-hint">Lista obejmuje do 50 ostatnich rozmów.</p>
        </aside>
        <div className="advisor-main">
          {selected ? (
            conversationId.success ? (
              <ConversationPanel key={conversationId.data} id={conversationId.data} />
            ) : (
              <p className="error-message" role="alert">
                Niepoprawny link rozmowy. Wybierz pozycję z historii lub rozpocznij nową.
              </p>
            )
          ) : (
            <NewConversation
              key={plan ?? 'new'}
              mealPlanId={planId.success ? planId.data : undefined}
              invalid={!!plan && !planId.success}
              opened={(id) => setParams({ conversation: id })}
            />
          )}
        </div>
      </div>
    </section>
  );
}
