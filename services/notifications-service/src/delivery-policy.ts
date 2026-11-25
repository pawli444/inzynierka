import { createHmac, randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { createLogger, ServiceUnavailableError } from '@nutriplan/common';
import type { MailMessage, MailTransport } from './mail.ts';
import { isCriticalTemplate, type TemplateName } from './templates.ts';

const defaultLogger = createLogger({ service: 'notifications-service' });
const reserveScript = `
local prior = redis.call('GET', KEYS[1])
if prior and prior ~= ARGV[1] then return {'DUPLICATE_MESSAGE', 0} end
if ARGV[2] == 'ordinary' then
  redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', tonumber(ARGV[3]) - 3600000)
  if redis.call('ZCARD', KEYS[2]) >= 10 then return {'RECIPIENT_RATE_LIMIT', 0} end
  redis.call('ZADD', KEYS[2], ARGV[3], ARGV[4])
  redis.call('EXPIRE', KEYS[2], 3600)
end
if not prior then redis.call('SET', KEYS[1], ARGV[1], 'EX', 300) end
if ARGV[5] ~= 'sendgrid' then return {'', 0} end
local count = redis.call('INCR', KEYS[3])
redis.call('EXPIREAT', KEYS[3], ARGV[6])
return {'', count}
`;

export function sendGridDailyLimit(env: NodeJS.ProcessEnv, mode: MailTransport['mode']) {
  if (mode !== 'sendgrid') return undefined;
  const value = env.SENDGRID_DAILY_LIMIT?.trim() ?? '';
  const limit = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(limit))
    throw new Error('Set SENDGRID_DAILY_LIMIT to the daily limit of the selected account');
  return limit;
}

export function createDeliveryPolicy(
  redis: Redis,
  {
    secret,
    dailyLimit,
    logger = defaultLogger,
  }: { secret: string; dailyLimit?: number; logger?: Pick<typeof defaultLogger, 'warn'> },
) {
  const hash = (data: string) => createHmac('sha256', secret).update(data).digest('hex');
  return {
    async reserve(
      message: MailMessage,
      {
        id,
        mode,
        template,
        now = new Date(),
      }: { id: string; mode: MailTransport['mode']; template?: TemplateName; now?: Date },
    ) {
      if (mode === 'noop') return null;
      const recipient = message.to.trim().toLowerCase();
      const fingerprint = JSON.stringify([recipient, message.subject, message.text, message.html]);
      const day = now.toISOString().slice(0, 10);
      const nextDay = Date.parse(day) / 1000 + 86400;
      let result;
      try {
        result = (await redis.eval(
          reserveScript,
          3,
          `notifications:dedupe:${hash(fingerprint)}`,
          `notifications:recipient:${hash(recipient)}`,
          `notifications:sendgrid:${day}`,
          id,
          isCriticalTemplate(template) ? 'critical' : 'ordinary',
          now.getTime(),
          randomUUID(),
          mode ?? 'mailhog',
          nextDay,
        )) as [string, number];
      } catch {
        throw new ServiceUnavailableError('Limiter wysyłki poczty jest niedostępny');
      }
      const [reason, count] = result;
      if (reason) logger.warn({ notificationId: id, reason }, 'Email sending skipped');
      if (dailyLimit && count === Math.ceil(dailyLimit * 0.8))
        logger.warn({ day, count, dailyLimit }, 'SendGrid daily usage reached 80 percent');
      return reason || null;
    },
  };
}

export type DeliveryPolicy = ReturnType<typeof createDeliveryPolicy>;
