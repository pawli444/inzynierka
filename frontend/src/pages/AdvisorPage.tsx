import { ListSkeleton } from '../components/ListSkeleton';
import { AdvisorReply } from '../components/AdvisorReply';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import axios from 'axios';
import { ArrowLeft, ArrowUp, Clock3, MessageCircle, Plus, RotateCw, X } from 'lucide-react';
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
const dateLabel = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
function ConversationPanel({
  id,
  mealPlanId,
  opened,
}: {
  id?: string;
  mealPlanId?: string;
  opened: (id: string) => void;
}) {
  const { user } = useAuth(),
    client = useQueryClient();
  const [draft, setDraft] = useState('');
  const [partialReply, setPartialReply] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const [createdId, setCreatedId] = useState<string>();
  const activeId = id ?? createdId;
  const key = ['ai-conversation', user?.id, activeId];
  const disclosure = useQuery({
    queryKey: ['ai-disclosure', user?.id],
    queryFn: ({ signal }) => getAiDisclosure(signal),
    enabled: !activeId,
    retry: false,
  });
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getConversation(activeId!, signal),
    enabled: !!activeId,
    retry: false,
    staleTime: 0,
  });
  const send = useMutation({
    mutationFn: async (content: string) => {
      let conversationId = activeId;
      if (!conversationId) {
        const created = await createConversation({
          externalProcessingAccepted: true,
          ...(mealPlanId ? { mealPlanId } : {}),
        });
        conversationId = created.id;
        setCreatedId(conversationId);
        client.setQueryData(['ai-conversation', user?.id, conversationId], {
          ...created,
          messages: [],
        });
        void client.invalidateQueries({ queryKey: ['ai-conversations', user?.id] });
      }
      const message = await sendAdvisorMessage({
        id: conversationId,
        content,
        onDelta: (text) => setPartialReply((current) => current + text),
      });
      return { message, conversationId };
    },
    onSettled: () => setPartialReply(''),
    onSuccess: async ({ message, conversationId }) => {
      setPartialReply('');
      const conversationKey = ['ai-conversation', user?.id, conversationId];
      client.setQueryData<ConversationDetail>(conversationKey, (current) =>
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
      await client.invalidateQueries({ queryKey: conversationKey });
    },
  });
  const typingEnabled = !send.isPending && (!activeId || (!!query.data && !query.isError));
  const ready =
    typingEnabled && (activeId ? !query.isFetching : !!disclosure.data && !disclosure.isError);
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [query.data?.messages.length, partialReply, send.isPending, send.isError]);
  const submit = () => {
    if (ready && draft.trim() && draft.trim().length <= 2000)
      send.mutate(draft.trim(), {
        onSuccess: ({ conversationId }) => {
          if (!id) opened(conversationId);
        },
      });
  };
  return (
    <div className="advisor-conversation">
      <div className="advisor-transcript" ref={viewport}>
        {activeId && query.isPending && <p role="status">Wczytuję rozmowę…</p>}
        {query.isError && (
          <div className="advisor-feedback" role="alert">
            {advisorError(query.error)}{' '}
            <button type="button" className="text-link" onClick={() => void query.refetch()}>
              Ponów
            </button>
          </div>
        )}
        {(!activeId || query.isSuccess) && !query.data?.messages.length && (
          <p className="advisor-greeting">Cześć! W czym mogę pomóc?</p>
        )}
        <ol
          className="advisor-messages"
          aria-label="Wiadomości rozmowy"
          aria-live="polite"
          aria-relevant="additions"
        >
          {query.data?.messages.map((message) => (
            <li
              key={message.id}
              className={message.role === 'USER' ? 'advisor-user' : 'advisor-assistant'}
            >
              <span className="sr-only">{message.role === 'USER' ? 'Ty' : 'Doradca AI'}</span>
              {message.role === 'USER' ? (
                <p className="advisor-message-text">{message.content}</p>
              ) : (
                <AdvisorReply content={message.content} />
              )}
            </li>
          ))}
          {send.isPending && draft.trim() && (
            <li className="advisor-user" aria-hidden="true">
              <p className="advisor-message-text">{draft.trim()}</p>
            </li>
          )}
          {send.isPending && partialReply && (
            <li className="advisor-assistant" aria-hidden="true">
              <AdvisorReply content={partialReply} />
            </li>
          )}
        </ol>
        {send.isPending && (
          <p className="advisor-feedback" role="status">
            Piszę…
          </p>
        )}
        {send.isError && (
          <div className="advisor-feedback" role="alert">
            <p>{advisorError(send.error)}</p>
            {axios.isAxiosError(send.error) &&
              send.error.response?.data?.error?.code === 'NUTRITION_PROFILE_REQUIRED' && (
                <Link className="text-link" to="/profile">
                  Profil żywieniowy
                </Link>
              )}
            {activeId &&
              (!axios.isAxiosError(send.error) ||
                !send.error.response ||
                send.error.response.status === 409) && (
                <button type="button" className="text-link" onClick={() => void query.refetch()}>
                  Odśwież rozmowę
                </button>
              )}
          </div>
        )}
      </div>
      <form
        className="advisor-composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="advisor-input-row">
          <label className="sr-only" htmlFor="advisor-message">
            Twoja wiadomość
          </label>
          <textarea
            id="advisor-message"
            rows={1}
            maxLength={2000}
            disabled={!typingEnabled}
            placeholder="Napisz wiadomość…"
            value={draft}
            aria-describedby={!activeId && disclosure.data ? 'advisor-disclosure' : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <button
            className="advisor-send"
            type="submit"
            aria-label="Wyślij wiadomość"
            title="Wyślij wiadomość"
            disabled={!ready || !draft.trim()}
          >
            <ArrowUp size={20} aria-hidden="true" />
          </button>
        </div>
        {!activeId && disclosure.data && (
          <details className="advisor-disclosure">
            <summary id="advisor-disclosure">Wiadomości i kontekst trafiają do Groq.</summary>
            <p>{disclosure.data.text}</p>
          </details>
        )}
        {!activeId && disclosure.isError && (
          <p className="advisor-disclosure" role="alert">
            Nie udało się wczytać informacji o Groq.{' '}
            <button className="text-link" type="button" onClick={() => void disclosure.refetch()}>
              Ponów
            </button>
          </p>
        )}
      </form>
    </div>
  );
}

export function AdvisorContent({
  selection,
  onSelect,
  close,
}: {
  selection: { conversation?: string; mealPlanId?: string };
  onSelect: (next: { conversation?: string; mealPlanId?: string }) => void;
  close?: () => void;
}) {
  const { user } = useAuth();
  const { conversation: selected, mealPlanId: plan } = selection;
  const [showHistory, setShowHistory] = useState(false);
  const [draftNumber, setDraftNumber] = useState(0);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const conversationId = z.uuid().safeParse(selected).data;
  const planId = z.uuid().safeParse(plan).data;
  const history = useQuery({
    queryKey: ['ai-conversations', user?.id],
    queryFn: ({ signal }) => getConversations(signal),
    enabled: showHistory,
    retry: false,
  });
  return (
    <div className="advisor-chat">
      <header className="advisor-bar">
        <MessageCircle size={19} aria-hidden="true" />
        {close ? <h2>Doradca AI</h2> : <h1>Doradca AI</h1>}
        <button
          ref={historyToggle}
          type="button"
          aria-label={showHistory ? 'Wróć do czatu' : 'Historia rozmów'}
          title={showHistory ? 'Wróć do czatu' : 'Historia rozmów'}
          aria-expanded={showHistory}
          aria-controls="advisor-history"
          onClick={() => setShowHistory((value) => !value)}
        >
          {showHistory ? (
            <ArrowLeft size={18} aria-hidden="true" />
          ) : (
            <Clock3 size={18} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-label="Nowa rozmowa"
          title="Nowa rozmowa"
          onClick={() => {
            setDraftNumber((value) => value + 1);
            setShowHistory(false);
            onSelect({});
          }}
        >
          <Plus size={21} aria-hidden="true" />
        </button>
        {close && (
          <button
            type="button"
            aria-label="Zamknij doradcę"
            title="Zamknij doradcę"
            onClick={close}
          >
            <X size={20} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="advisor-history" id="advisor-history" hidden={!showHistory}>
        <h2>Historia rozmów</h2>
        {history.isPending && <ListSkeleton label="Wczytuję historię…" rows={2} />}
        {history.isError && (
          <p className="advisor-feedback" role="alert">
            {advisorError(history.error)}{' '}
            <button className="text-link" type="button" onClick={() => void history.refetch()}>
              <RotateCw size={15} aria-hidden="true" /> Ponów
            </button>
          </p>
        )}
        {history.data?.length === 0 && <p>Brak rozmów.</p>}
        <ul>
          {history.data?.map((conversation) => (
            <li key={conversation.id}>
              <button
                type="button"
                aria-current={selected === conversation.id ? 'page' : undefined}
                onClick={() => {
                  onSelect({ conversation: conversation.id });
                  setShowHistory(false);
                  historyToggle.current?.focus();
                }}
              >
                Rozmowa {dateLabel.format(new Date(conversation.createdAt))}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="advisor-main" hidden={showHistory}>
        {(selected && !conversationId) || (plan && !planId) ? (
          <p className="advisor-feedback" role="alert">
            Niepoprawny link do rozmowy lub jadłospisu.
          </p>
        ) : (
          <ConversationPanel
            key={conversationId ?? planId ?? `new-${draftNumber}`}
            id={conversationId}
            mealPlanId={planId}
            opened={(id) => onSelect({ conversation: id })}
          />
        )}
      </div>
    </div>
  );
}

export function AdvisorPage() {
  usePageTitle('Doradca AI');
  const [params, setParams] = useSearchParams();
  return (
    <section className="advisor-page">
      <AdvisorContent
        selection={{
          conversation: params.get('conversation') ?? undefined,
          mealPlanId: params.get('mealPlanId') ?? undefined,
        }}
        onSelect={({ conversation, mealPlanId }) =>
          setParams(conversation ? { conversation } : mealPlanId ? { mealPlanId } : {})
        }
      />
    </section>
  );
}
