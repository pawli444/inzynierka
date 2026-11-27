import { Router, type RequestHandler, type Response } from 'express';
import type Redis from 'ioredis';
import { z } from 'zod';
import {
  authenticate,
  createRedisRateLimiter,
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  normalizeError,
  ServiceUnavailableError,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { RecommendationsConfig } from '../config/http.ts';
import {
  AI_DISCLOSURE,
  AI_DISCLOSURE_VERSION,
  AI_DISCLAIMER,
  ADVISOR_HISTORY_TURNS,
  advisorMessages,
  redactPersonalData,
  safeNutritionContext,
} from './context.ts';
import { createGroqProvider, type AiProvider } from './groq.ts';
import { advisorRefusal, checkedAdvisorOutput, safetyRefusal } from './policy.ts';

const LOCAL_POLICY_MODEL = 'local-policy';

async function advisorHistory(db: PrismaClient, conversationId: string, revision: number) {
  const turns = await db.$queryRaw<{ question: string; answer: string }[]>`
    SELECT question.content AS question, answer.content AS answer
    FROM "AiMessage" AS answer
    JOIN "AiMessage" AS question ON question."conversationId" = answer."conversationId"
      AND question.ordinal = answer.ordinal - 1 AND question.role = 'USER'
    WHERE answer."conversationId" = ${conversationId} AND answer.role = 'ASSISTANT'
      AND answer.ordinal < ${revision * 2} AND answer.model IS DISTINCT FROM ${LOCAL_POLICY_MODEL}
    ORDER BY answer.ordinal DESC LIMIT ${ADVISOR_HISTORY_TURNS}
  `;
  return turns
    .reverse()
    .filter(({ question, answer }) => !safetyRefusal(question) && !safetyRefusal(answer))
    .flatMap(({ question, answer }) => [
      { role: 'user' as const, content: question },
      { role: 'assistant' as const, content: answer },
    ]);
}

const route =
  (handler: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

function writeEvent(response: Response, event: object) {
  if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function createAiRouter({
  db,
  config,
  redis,
  provider = createGroqProvider(),
  fetchImpl = fetch,
  rateLimiterFactory = createRedisRateLimiter,
}: {
  db: PrismaClient;
  config: RecommendationsConfig;
  redis: Redis;
  provider?: AiProvider;
  fetchImpl?: typeof fetch;
  rateLimiterFactory?: typeof createRedisRateLimiter;
}) {
  const router = Router();
  router.use('/api/v1/ai', authenticate({ secret: config.jwtSecret }));
  router.get('/api/v1/ai/disclosure', (_req, res) => {
    res.json({ data: { version: AI_DISCLOSURE_VERSION, text: AI_DISCLOSURE } });
  });
  router.post(
    '/api/v1/ai/conversations',
    route(async (req, res) => {
      const parsed = z
        .object({
          externalProcessingAccepted: z.literal(true),
          mealPlanId: z.string().uuid().optional(),
        })
        .strict()
        .safeParse(req.body);
      if (!parsed.success) throw new ValidationError(AI_DISCLOSURE);
      if (parsed.data.mealPlanId) {
        const plan = await db.mealPlan.findUnique({ where: { id: parsed.data.mealPlanId } });
        if (!plan) throw new NotFoundError('Meal plan not found');
        if (plan.userId !== req.user!.id) throw new ForbiddenError();
      }
      const conversation = await db.aiConversation.create({
        data: {
          userId: req.user!.id,
          mealPlanId: parsed.data.mealPlanId,
          disclosureVersion: AI_DISCLOSURE_VERSION,
          externalAcceptedAt: new Date(),
        },
      });
      res.status(201).json({ data: conversation, disclosure: AI_DISCLOSURE });
    }),
  );
  router.get(
    '/api/v1/ai/conversations',
    route(async (req, res) => {
      res.json({
        data: await db.aiConversation.findMany({
          where: { userId: req.user!.id },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      });
    }),
  );
  const owned = async (id: string, userId: string) => {
    const conversation = await db.aiConversation.findUnique({ where: { id } });
    if (!conversation) throw new NotFoundError('Conversation not found');
    if (conversation.userId !== userId) throw new ForbiddenError();
    return conversation;
  };
  router.get(
    '/api/v1/ai/conversations/:id',
    route(async (req, res) => {
      const conversation = await owned(req.params.id, req.user!.id);
      const messages = await db.aiMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { ordinal: 'desc' },
        take: 100,
      });
      res.json({ data: { ...conversation, messages: messages.reverse() } });
    }),
  );
  router.post(
    '/api/v1/ai/conversations/:id/messages',
    rateLimiterFactory({
      redis,
      max: 20,
      windowMs: 3600000,
      keyPrefix: 'ai-messages',
      fallbackToMemory: true,
    }),
    route(async (req, res) => {
      const started = Date.now();
      const wantsStream = req
        .get('accept')
        ?.split(',')
        .some((value) => value.trim() === 'text/event-stream');
      res.vary('Accept');
      const text = z
        .object({ content: z.string().trim().min(1).max(2000) })
        .strict()
        .safeParse(req.body);
      if (!text.success) throw new ValidationError('Message must contain 1–2000 characters');
      const conversation = await owned(req.params.id, req.user!.id);
      const blocked = safetyRefusal(text.data.content);
      const history = blocked
        ? []
        : await advisorHistory(db, conversation.id, conversation.revision);
      const refusal = blocked ?? advisorRefusal(text.data.content, history.length > 0);
      if (refusal?.reason === 'PROMPT_INJECTION')
        console.warn(
          JSON.stringify({
            event: 'ai_policy_rejection',
            reason: refusal.reason,
            correlationId: req.correlationId,
          }),
        );
      let profile: Record<string, unknown> = {};
      if (!refusal)
        try {
          const response = await fetchImpl(
            new URL(`/internal/users/${req.user!.id}/nutrition-profile`, config.usersUrl),
            {
              headers: { 'X-Service-Token': config.serviceToken },
              signal: AbortSignal.timeout(1500),
            },
          );
          if (response.status === 404)
            throw new AppError('Uzupełnij profil żywieniowy', {
              statusCode: 422,
              code: 'NUTRITION_PROFILE_REQUIRED',
            });
          if (!response.ok) throw new Error('Upstream unavailable');
          profile = (await response.json()).data;
          if (!profile || typeof profile !== 'object') throw new Error('Invalid profile');
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new ServiceUnavailableError('Profil żywieniowy jest niedostępny');
        }
      const plan = conversation.mealPlanId
        ? await db.mealPlan.findUnique({
            where: { id: conversation.mealPlanId },
            include: { days: true },
          })
        : null;
      if (plan && plan.userId !== req.user!.id) throw new ForbiddenError();
      const messages = advisorMessages(
        safeNutritionContext(profile, plan ?? undefined),
        history,
        text.data.content,
      );
      if (wantsStream) {
        res.status(200).set({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
        });
        writeEvent(res, { type: 'processing' });
      }
      try {
        const reply = refusal
          ? { text: refusal.text, tokensUsed: 0, latencyMs: 0, model: LOCAL_POLICY_MODEL }
          : await provider.complete(messages, Math.max(1, 15000 - (Date.now() - started) - 250));
        if (Date.now() - started >= 15000)
          throw new ServiceUnavailableError('Doradca AI przekroczył limit czasu');
        const answer = refusal?.text ?? checkedAdvisorOutput(reply.text, text.data.content);
        const content = `${redactPersonalData(answer)}\n\n${AI_DISCLAIMER}`;
        const saved = await db.$transaction(
          async (tx) => {
            const updated = await tx.aiConversation.updateMany({
              where: { id: conversation.id, userId: req.user!.id, revision: conversation.revision },
              data: { revision: { increment: 1 } },
            });
            if (!updated.count)
              throw new ConflictError('Conversation changed; refresh before retrying');
            await tx.aiMessage.create({
              data: {
                conversationId: conversation.id,
                role: 'USER',
                content: redactPersonalData(text.data.content),
                ordinal: conversation.revision * 2,
              },
            });
            const message = await tx.aiMessage.create({
              data: {
                conversationId: conversation.id,
                role: 'ASSISTANT',
                content,
                tokensUsed: reply.tokensUsed,
                latencyMs: reply.latencyMs,
                model: reply.model,
                ordinal: conversation.revision * 2 + 1,
              },
            });
            if (Date.now() - started >= 15000)
              throw new ServiceUnavailableError('Doradca AI przekroczył limit czasu');
            return message;
          },
          {
            timeout: Math.max(1, 15000 - (Date.now() - started)),
            maxWait: Math.max(1, 15000 - (Date.now() - started)),
          },
        );
        if (!wantsStream) {
          res.status(201).json({ data: saved });
          return;
        }
        // Publish only after the entire output passes policy checks and the transaction commits.
        for (const segment of saved.content.split(/(?<=\n\n)/))
          writeEvent(res, { type: 'delta', text: segment });
        writeEvent(res, { type: 'message', data: saved });
        res.end();
      } catch (error) {
        if (!wantsStream) throw error;
        const { code, statusCode } = normalizeError(error);
        if (statusCode >= 500)
          console.warn(
            JSON.stringify({ event: 'ai_stream_failed', code, correlationId: req.correlationId }),
          );
        writeEvent(res, { type: 'error', status: statusCode, code });
        res.end();
      }
    }),
  );
  return router;
}
