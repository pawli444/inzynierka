import { z } from 'zod';
import axios, { type AxiosResponse } from 'axios';
import { api, apiError } from './http';
export const conversationSchema = z.object({
  id: z.uuid(),
  mealPlanId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  revision: z.number().int(),
});
export const messageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['USER', 'ASSISTANT']),
  content: z.string(),
  createdAt: z.iso.datetime(),
  ordinal: z.number().int(),
});
export const conversationDetailSchema = conversationSchema.extend({
  messages: z.array(messageSchema),
});
export type Conversation = z.infer<typeof conversationSchema>;
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;
export async function getAiDisclosure(signal?: AbortSignal) {
  return z
    .object({ version: z.string().min(1), text: z.string().min(1) })
    .parse((await api.get('/ai/disclosure', { signal })).data.data);
}
export async function getConversations(signal?: AbortSignal) {
  return z
    .array(conversationSchema)
    .parse((await api.get('/ai/conversations', { signal })).data.data);
}
export async function createConversation(input: {
  externalProcessingAccepted: true;
  mealPlanId?: string;
}) {
  return conversationSchema.parse((await api.post('/ai/conversations', input)).data.data);
}
export async function getConversation(id: string, signal?: AbortSignal) {
  return conversationDetailSchema.parse(
    (await api.get(`/ai/conversations/${id}`, { signal })).data.data,
  );
}
const streamEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('processing') }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  z.object({ type: z.literal('message'), data: messageSchema }),
  z.object({
    type: z.literal('error'),
    status: z.number().int().min(400).max(599),
    code: z.string(),
  }),
]);
type StreamEvent = z.infer<typeof streamEvent>;

async function readReply(
  response: AxiosResponse<ReadableStream<Uint8Array>>,
  onDelta: (text: string) => void,
) {
  const contentType = String(response.headers['content-type']);
  if (!contentType.startsWith('text/event-stream')) {
    const body = await new Response(response.data).json();
    return messageSchema.parse(body.data);
  }

  const reader = response.data.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new axios.AxiosError('Advisor stream ended without a reply');
      pending += decoder.decode(value, { stream: true });
      let frameEnd = pending.indexOf('\n\n');
      while (frameEnd >= 0) {
        const frame = pending.slice(0, frameEnd);
        pending = pending.slice(frameEnd + 2);
        frameEnd = pending.indexOf('\n\n');
        if (!frame.startsWith('data: ')) continue;
        const event: StreamEvent = streamEvent.parse(JSON.parse(frame.slice(6)));
        if (event.type === 'delta') onDelta(event.text);
        if (event.type === 'message') return event.data;
        if (event.type === 'error')
          throw new axios.AxiosError(
            'Advisor request failed',
            undefined,
            response.config,
            undefined,
            {
              ...response,
              status: event.status,
              data: { error: { code: event.code } },
            },
          );
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function sendAdvisorMessage(input: {
  id: string;
  content: string;
  onDelta?: (text: string) => void;
}) {
  let response: AxiosResponse<ReadableStream<Uint8Array>>;
  try {
    response = await api.post(
      `/ai/conversations/${input.id}/messages`,
      { content: input.content },
      {
        adapter: 'fetch',
        headers: { Accept: 'text/event-stream' },
        responseType: 'stream',
        maxContentLength: 256 * 1024,
      },
    );
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.data instanceof ReadableStream)
      error.response.data = await new Response(error.response.data).json().catch(() => undefined);
    throw error;
  }
  return readReply(response, input.onDelta ?? (() => undefined));
}
export function advisorError(error: unknown) {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 429)
      return 'Osiągnięto limit prób wysyłania wiadomości (20 na godzinę). Wróć później; jadłospis i zamówienia działają dalej.';
    if (status === 503 || status === 504)
      return 'Doradca AI jest chwilowo niedostępny. Twoja wiadomość pozostała w polu tekstowym. Odśwież rozmowę przed ponowieniem; możesz dalej korzystać z jadłospisu i zamówień.';
    if (status === 422 && error.response?.data?.error?.code === 'NUTRITION_PROFILE_REQUIRED')
      return 'Uzupełnij profil żywieniowy, aby doradca mógł wyjaśnić Twoje cele.';
    if (status === 409)
      return 'Rozmowa zmieniła się w innej karcie. Odśwież ją i sprawdź historię przed ponownym wysłaniem.';
    if (status === 403 || status === 404)
      return 'Ta rozmowa nie jest dostępna na Twoim koncie. Wybierz inną lub rozpocznij nową.';
    if (!error.response)
      return 'Nie otrzymano odpowiedzi serwera. Wiadomość pozostała w polu tekstowym. Odśwież historię przed ponowieniem, aby sprawdzić, czy została zapisana.';
  }
  return apiError(error, 'Nie udało się wczytać lub zapisać rozmowy. Spróbuj odświeżyć dane.');
}
