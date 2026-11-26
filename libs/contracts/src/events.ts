import { z } from 'zod';

export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

export const eventTypes = [
  'user.registered',
  'user.password.reset.requested',
  'user.password.changed',
  'user.account.locked',
  'user.profile.updated',
  'order.created',
  'order.status.changed',
  'payment.succeeded',
  'payment.failed',
  'payment.expired',
  'payment.refunded',
  'order.confirmed',
  'order.cancelled',
  'subscription.renewal.reminder',
  'delivery.scheduled',
  'delivery.reminder',
  'delivery.completed',
  'mealplan.generated',
  'menu.updated',
] as const;

export const eventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  type: z.enum(eventTypes),
  version: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  correlationId: z.string().uuid(),
  producer: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

export const userRegisteredPayloadSchema = z.object({
  userId: z.string().uuid(),
  email: z.string().email(),
  firstName: z.string().min(1),
});

export const orderCreatedPayloadSchema = z.object({
  mealPlanId: z.string().uuid(),
  orderId: z.string().uuid(),
  userId: z.string().uuid(),
  amount: z.number().int().nonnegative(),
  currency: z.string().length(3),
});

export const subscriptionRenewalReminderPayloadSchema = z
  .object({
    subscriptionId: z.uuid(),
    userId: z.uuid(),
    renewsAt: z.iso.datetime(),
    weekStart: z.iso.date(),
  })
  .strict();
