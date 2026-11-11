import { ServiceUnavailableError } from '@nutriplan/common';
import { z } from 'zod';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface ChatReply {
  text: string;
  tokensUsed: number;
  latencyMs: number;
  model: string;
}
export interface AiProvider {
  complete(messages: ChatMessage[], budgetMs?: number): Promise<ChatReply>;
}

const responseSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().min(1).max(20000) }) }))
    .min(1),
  usage: z.object({ total_tokens: z.number().int().nonnegative() }),
});

export function createGroqProvider({
  apiKey = process.env.GROQ_API_KEY,
  model = process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
  fetchImpl = fetch,
  timeoutMs = Number(process.env.GROQ_TIMEOUT_MS ?? 15000),
}: {
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): AiProvider {
  return {
    async complete(messages, budgetMs = timeoutMs) {
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1)
        throw new ServiceUnavailableError('Nieprawidłowa konfiguracja limitu Groq');
      if (!apiKey)
        throw new ServiceUnavailableError('Doradca AI jest niedostępny: brak konfiguracji Groq');
      const start = Date.now();
      const deadline = start + Math.max(1, Math.min(15000, timeoutMs, budgetMs));
      for (let attempt = 0; attempt < 2; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              messages,
              max_completion_tokens: 700,
              temperature: 0.3,
              ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
            }),
            signal: AbortSignal.timeout(remaining),
          });
          if (!response.ok) {
            if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
              await response.body?.cancel();
              continue;
            }
            throw new ServiceUnavailableError('Doradca AI jest chwilowo niedostępny');
          }
          const data = responseSchema.parse(await response.json());
          if (Date.now() >= deadline) break;
          return {
            text: data.choices[0].message.content,
            tokensUsed: data.usage.total_tokens,
            latencyMs: Date.now() - start,
            model,
          };
        } catch (error) {
          if (error instanceof ServiceUnavailableError) throw error;
          if (attempt === 1 || Date.now() >= deadline) break;
        }
      }
      throw new ServiceUnavailableError('Doradca AI przekroczył limit czasu lub jest niedostępny');
    },
  };
}
