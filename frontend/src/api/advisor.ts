import { z } from 'zod';
import axios from 'axios';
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
export async function sendAdvisorMessage(input: { id: string; content: string }) {
  return messageSchema.parse(
    (await api.post(`/ai/conversations/${input.id}/messages`, { content: input.content })).data
      .data,
  );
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
