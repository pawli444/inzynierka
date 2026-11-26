import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
  ValidationError,
} from '@nutriplan/common';
import {
  MAX_ORDER_TOTAL_PLN,
  MIN_PAYABLE_TOTAL_PLN,
  discountCodeSchema,
  eventEnvelopeSchema,
  orderCreatedPayloadSchema,
  orderMealSlots as SLOTS,
} from '@nutriplan/contracts';
import type { PrismaClient } from './generated/prisma/client.ts';
import type { OrdersConfig } from './config.ts';
import { discountQuote } from './discounts.ts';
import {
  lockRenewalForOrder,
  nextSubscriptionWeek,
  type RenewalOrderContext,
} from './subscriptions.ts';

const DAY_MS = 86400000;
export const checkoutBody = z
  .object({
    mealPlanId: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase()),
    addressId: z
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    discountCode: discountCodeSchema.optional(),
    expectedTotalPln: z.int().min(MIN_PAYABLE_TOTAL_PLN).max(MAX_ORDER_TOTAL_PLN).optional(),
  })
  .strict()
  .refine((body) => (body.discountCode === undefined) === (body.expectedTotalPln === undefined));
export const idempotencyHeader = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const money = z.number().int().positive().max(2147483647);
const offerSchema = z.object({
  verifiedAt: z.string().datetime(),
  profileVersion: z.number().int().positive(),
  menuVersion: z.number().int().positive(),
  evaluation: z.object({ feasible: z.literal(true), totalCost: money }),
  plan: z.object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    status: z.literal('ACCEPTED'),
    weekStart: z.string().datetime(),
    totalCostPln: money,
    days: z
      .array(
        z.object({
          dayOfWeek: z.number().int().min(1).max(7),
          date: z.string().datetime(),
          items: z
            .array(
              z.object({
                slot: z.enum(SLOTS),
                mealId: z.string().uuid(),
                mealName: z.string().min(1).max(500),
                pricePln: money,
                mealVersion: z.number().int().positive(),
              }),
            )
            .length(5),
        }),
      )
      .length(7),
  }),
});
const addressSchema = z.object({
  data: z.object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    street: z.string().min(1),
    city: z.string().min(1),
    postalCode: z.string().regex(/^\d{2}-\d{3}$/),
    latitude: z.union([z.string(), z.number()]).nullable().optional(),
    longitude: z.union([z.string(), z.number()]).nullable().optional(),
    verificationStatus: z.string(),
  }),
});
const detail = {
  items: { orderBy: [{ deliveryDate: 'asc' as const }, { slot: 'asc' as const }] },
  history: { orderBy: { createdAt: 'asc' as const } },
};

export function assertDeliveryLeadTime(startDate: Date, checkoutStartedAt: Date) {
  if (startDate.getTime() < checkoutStartedAt.getTime() + 48 * 3600000)
    throw new ValidationError(
      'Pierwsza dostawa musi być co najmniej 48 godzin od rozpoczęcia checkoutu',
    );
}

/** Client shape only. Neither source snapshots nor availability affect this hash. */
export const checkoutHash = (body: z.infer<typeof checkoutBody>) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        mealPlanId: body.mealPlanId,
        ...(body.addressId ? { addressId: body.addressId } : {}),
        ...(body.discountCode
          ? { discountCode: body.discountCode, expectedTotalPln: body.expectedTotalPln }
          : {}),
      }),
    )
    .digest('hex');

function checkoutRequester(
  config: OrdersConfig,
  correlationId: string,
  fetchImpl: typeof fetch,
  addressId?: string,
) {
  return async (base: string, path: string, options: RequestInit, kind: 'offer' | 'address') => {
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, base), {
        ...options,
        headers: {
          'X-Service-Token': config.serviceToken,
          'X-Correlation-Id': correlationId,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      throw new ServiceUnavailableError('Nie można zweryfikować planu lub adresu');
    }
    if (kind === 'offer' && response.status === 403) throw new ForbiddenError();
    if (kind === 'offer' && [409, 422].includes(response.status))
      throw new AppError('Plan jest nieaktualny lub nie został zaakceptowany', {
        statusCode: 409,
        code: 'PLAN_STALE',
      });
    if (kind === 'offer' && response.status === 400)
      throw new ValidationError('Nieprawidłowy termin planu');
    if (response.status === 404)
      throw new ValidationError(
        kind === 'address'
          ? addressId
            ? 'Wybrany adres dostawy nie istnieje'
            : 'Dodaj domyślny adres dostawy'
          : 'Plan nie istnieje',
      );
    if (!response.ok)
      throw new ServiceUnavailableError('Walidacja planu lub adresu jest niedostępna');
    try {
      return await response.json();
    } catch {
      throw new ServiceUnavailableError('Nieprawidłowa odpowiedź serwisu');
    }
  };
}

function verifiedOffer(
  rawOffer: unknown,
  userId: string,
  mealPlanId: string,
  checkoutStartedAt: Date,
) {
  const parsed = z.object({ data: offerSchema }).safeParse(rawOffer);
  if (!parsed.success) throw new ServiceUnavailableError('Nieprawidłowa migawka oferty');
  const offer = parsed.data.data;
  const plan = offer.plan;
  if (plan.userId !== userId) throw new ForbiddenError();
  if (plan.id !== mealPlanId) throw new ServiceUnavailableError('Odpowiedź zawiera inny plan');
  const startDate = new Date(plan.weekStart);
  // Dates in this contract are UTC dates; never silently truncate a time or shift days.
  if (startDate.toISOString().slice(11) !== '00:00:00.000Z')
    throw new ServiceUnavailableError('Nieprawidłowa data planu');
  assertDeliveryLeadTime(startDate, checkoutStartedAt);
  const days = [...plan.days].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
  for (const [index, day] of days.entries()) {
    if (
      day.dayOfWeek !== index + 1 ||
      new Date(day.date).getTime() !== startDate.getTime() + index * DAY_MS ||
      new Set(day.items.map((i) => i.slot)).size !== 5
    )
      throw new ServiceUnavailableError('Oferta nie obejmuje siedmiu pełnych dni');
  }
  const items = days.flatMap((day) =>
    day.items.map((item) => ({
      deliveryDate: new Date(day.date),
      slot: item.slot,
      mealId: item.mealId,
      mealName: item.mealName,
      unitPricePln: item.pricePln,
      quantity: 1,
    })),
  );
  const subtotal = items.reduce((sum, item) => sum + item.unitPricePln, 0);
  if (
    subtotal > 2147483647 ||
    subtotal !== plan.totalCostPln ||
    subtotal !== offer.evaluation.totalCost
  )
    throw new ServiceUnavailableError('Niespójna kwota zweryfikowanej oferty');
  if (subtotal > MAX_ORDER_TOTAL_PLN)
    throw new ValidationError(`Maksymalna kwota zamówienia to ${MAX_ORDER_TOTAL_PLN / 100} zł`);
  const verifiedAt = Date.parse(offer.verifiedAt);
  if (verifiedAt < checkoutStartedAt.getTime() - 30000 || verifiedAt > Date.now() + 5000)
    throw new ServiceUnavailableError('Walidacja oferty jest zbyt stara');
  return { offer, items, subtotal, startDate };
}

function fetchOffer(
  request: ReturnType<typeof checkoutRequester>,
  config: OrdersConfig,
  userId: string,
  mealPlanId: string,
  renewalId?: string,
) {
  return request(
    config.recommendationsUrl,
    `/internal/meal-plans/${mealPlanId}/validate-order`,
    { method: 'POST', body: JSON.stringify({ userId, renewalId }) },
    'offer',
  );
}

export async function quoteOrderDiscount({
  db,
  config,
  userId,
  mealPlanId,
  code,
  correlationId,
  fetchImpl = fetch,
}: {
  db: PrismaClient;
  config: OrdersConfig;
  userId: string;
  mealPlanId: string;
  code: string;
  correlationId: string;
  fetchImpl?: typeof fetch;
}) {
  const startedAt = new Date();
  const request = checkoutRequester(config, correlationId, fetchImpl);
  const rawOffer = await fetchOffer(request, config, userId, mealPlanId);
  const { subtotal } = verifiedOffer(rawOffer, userId, mealPlanId, startedAt);
  const { subtotalPln, discountPln, totalPln } = await discountQuote(db, code, userId, subtotal);
  return { code, subtotalPln, discountPln, totalPln };
}

export async function createOrder({
  db,
  config,
  userId,
  key,
  body,
  correlationId,
  checkoutStartedAt = new Date(),
  fetchImpl = fetch,
  renewal,
}: {
  db: PrismaClient;
  config: OrdersConfig;
  userId: string;
  key: string;
  body: z.infer<typeof checkoutBody>;
  correlationId: string;
  checkoutStartedAt?: Date;
  fetchImpl?: typeof fetch;
  renewal?: RenewalOrderContext;
}) {
  if (
    renewal
      ? key !== `renewal:${renewal.renewalId}` || body.discountCode
      : key.startsWith('renewal:')
  )
    throw new ValidationError('Nieprawidłowy klucz zamówienia');
  const hash = checkoutHash(body);
  const recover = async () => {
    const existing = await db.order.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
      include: detail,
    });
    if (existing && existing.requestHash !== hash)
      throw new ConflictError('Idempotency-Key został już użyty z inną treścią');
    return existing;
  };
  const existing = await recover();
  if (existing) return { order: existing, replayed: true };
  const usedPlan = await db.order.findUnique({ where: { mealPlanId: body.mealPlanId } });
  if (usedPlan) {
    if (usedPlan.userId !== userId) throw new ForbiddenError();
    throw new ConflictError('Ten plan ma już zamówienie');
  }

  const request = checkoutRequester(config, correlationId, fetchImpl, body.addressId);
  let rawOffer: unknown;
  let rawAddress: unknown;
  try {
    [rawOffer, rawAddress] = await Promise.all([
      fetchOffer(request, config, userId, body.mealPlanId, renewal?.renewalId),
      request(
        config.usersUrl,
        `/internal/users/${userId}/address${body.addressId ? `?addressId=${body.addressId}` : ''}`,
        {},
        'address',
      ),
    ]);
  } catch (error) {
    // Another identical checkout may have committed while its plan projection was changing.
    const raced = await recover();
    if (raced) return { order: raced, replayed: true };
    throw error;
  }
  const address = addressSchema.safeParse(rawAddress);
  if (!address.success) throw new ServiceUnavailableError('Nieprawidłowa migawka adresu');
  if (address.data.data.userId !== userId) throw new ForbiddenError();
  if (body.addressId && address.data.data.id !== body.addressId)
    throw new ServiceUnavailableError('Odpowiedź zawiera inny adres');
  const { offer, items, subtotal, startDate } = verifiedOffer(
    rawOffer,
    userId,
    body.mealPlanId,
    checkoutStartedAt,
  );
  const plan = offer.plan;
  try {
    const order = await db.$transaction(
      async (tx) => {
        const discount = body.discountCode
          ? await discountQuote(tx, body.discountCode, userId, subtotal, {
              lock: true,
              expectedTotalPln: body.expectedTotalPln,
            })
          : undefined;
        const total = discount?.totalPln ?? subtotal;
        const subscription =
          renewal &&
          (await lockRenewalForOrder(tx, renewal, {
            userId,
            startDate,
            amount: total,
          }));
        const [{ value }] = await tx.$queryRaw<
          { value: bigint }[]
        >`SELECT nextval('"OrderNumberSequence"') AS value`;
        const orderId = randomUUID();
        const created = await tx.order.create({
          data: {
            id: orderId,
            orderNumber: `NP-${checkoutStartedAt.getUTCFullYear()}-${value.toString().padStart(6, '0')}`,
            userId,
            mealPlanId: plan.id,
            idempotencyKey: key,
            requestHash: hash,
            subtotalPln: subtotal,
            totalPln: total,
            discountPln: discount?.discountPln ?? 0,
            discountCodeId: discount?.discountCodeId,
            startDate,
            endDate: new Date(startDate.getTime() + 6 * DAY_MS),
            addressSnapshot: address.data.data,
            offerSnapshot: offer,
            renewalSubscriptionId: subscription?.id,
            nextRenewalPaymentAt: subscription ? new Date() : undefined,
            checkoutStartedAt,
            items: { create: items },
            history: { create: { to: 'PENDING_PAYMENT', reason: 'Złożenie zamówienia' } },
          },
          include: detail,
        });
        const eventId = randomUUID();
        const payload = orderCreatedPayloadSchema.parse({
          orderId,
          mealPlanId: plan.id,
          userId,
          amount: total,
          currency: 'PLN',
        });
        const envelope = eventEnvelopeSchema.parse({
          eventId,
          type: 'order.created',
          version: 1,
          occurredAt: created.createdAt.toISOString(),
          correlationId,
          producer: 'orders-service',
          payload,
        });
        await tx.outboxEvent.create({
          data: {
            id: eventId,
            type: 'order.created',
            aggregateId: orderId,
            sequence: 1,
            payload: { ...envelope, payload },
          },
        });
        if (subscription)
          await tx.subscription.update({
            where: { id: subscription.id },
            data: nextSubscriptionWeek(subscription),
          });
        return created;
      },
      { isolationLevel: 'ReadCommitted' },
    );
    return { order, replayed: false };
  } catch (error) {
    const raced = await recover();
    if (raced) return { order: raced, replayed: true };
    if (await db.order.findUnique({ where: { mealPlanId: body.mealPlanId } }))
      throw new ConflictError('Ten plan ma już zamówienie');
    throw error;
  }
}
