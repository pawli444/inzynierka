import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  logger as defaultLogger,
} from '@nutriplan/common';
import {
  MAX_ORDER_TOTAL_PLN,
  MIN_PAYABLE_TOTAL_PLN,
  orderMealSlots,
  orderStatusSchema,
} from '@nutriplan/contracts';
import type Stripe from 'stripe';
import type { Payment, Prisma, PrismaClient } from './generated/prisma/client.ts';
import type { PaymentsConfig } from './config.ts';
import { STRIPE_API_VERSION, type PaymentProvider } from './stripe.ts';
import { MOCK_CHECKOUT_ORIGIN } from './mock-provider.ts';
import { recurringConsentSchema, type RecurringConsent } from './mandate.ts';

export const checkoutBody = z
  .object({
    orderId: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase()),
    recurringConsent: recurringConsentSchema.optional(),
  })
  .strict();
const money = z.number().int().nonnegative().max(99999999);
const orderSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  orderNumber: z.string().min(1).max(128),
  status: orderStatusSchema,
  totalPln: money.positive(),
  subtotalPln: money.positive(),
  deliveryFeePln: money,
  discountPln: money,
  currency: z.literal('PLN'),
  cancellation: z.object({ actorId: z.uuid() }).nullish(),
  renewalSubscriptionId: z.uuid().nullish(),
  renewalSubscription: z
    .object({
      id: z.uuid(),
      userId: z.uuid(),
      paymentMandateId: z.uuid(),
      status: z.enum(['ACTIVE', 'PAUSED', 'CANCELLED']),
      maxTotalPln: money.positive(),
    })
    .nullish(),
  startDate: z.string().datetime(),
  endDate: z.string().datetime(),
  items: z
    .array(
      z.object({
        id: z.string().uuid(),
        mealName: z.string().min(1).max(500),
        deliveryDate: z.string().datetime(),
        slot: z.enum(orderMealSlots),
        quantity: z.literal(1),
        unitPricePln: money.positive(),
      }),
    )
    .length(35),
});
type Order = z.infer<typeof orderSchema>;
export type CheckoutLogger = Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>;

/** JSONB changes key order; hashing must not depend on that order. */
export function intentHash(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (input && typeof input === 'object')
      return Object.fromEntries(
        Object.entries(input)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      );
    return input;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

export async function lockCheckout(tx: Prisma.TransactionClient, orderId: string) {
  const key = `checkout:${orderId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

function cancellationConflict() {
  return new ConflictError('Zamówienie jest anulowane. Checkout jest niedostępny');
}

export async function loadOrder(
  config: PaymentsConfig,
  id: string,
  correlationId: string,
  fetchImpl: typeof fetch,
) {
  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(new URL(`/internal/orders/${id}`, config.ordersUrl), {
      headers: { 'X-Service-Token': config.serviceToken, 'X-Correlation-Id': correlationId },
      signal: AbortSignal.timeout(4000),
    });
    if (response.ok) body = await response.json();
  } catch {
    throw new ServiceUnavailableError('Nie można sprawdzić zamówienia');
  }
  if (response.status === 404) throw new NotFoundError('Zamówienie nie istnieje');
  if (!response.ok) throw new ServiceUnavailableError('Serwis zamówień jest niedostępny');
  const parsed = z.object({ data: orderSchema }).safeParse(body);
  if (!parsed.success || parsed.data.data.id !== id)
    throw new ServiceUnavailableError('Nieprawidłowa migawka zamówienia');
  return parsed.data.data;
}

export function assertAmountAndDays(order: Order) {
  const subtotal = order.items.reduce((sum, item) => sum + item.unitPricePln * item.quantity, 0);
  const start = Date.parse(order.startDate);
  const dates = new Set<string>();
  const slots = new Set<string>();
  for (const item of order.items) {
    const offset = (Date.parse(item.deliveryDate) - start) / 86400000;
    if (!Number.isInteger(offset) || offset < 0 || offset > 6)
      throw new ServiceUnavailableError('Nieprawidłowe daty pozycji zamówienia');
    dates.add(item.deliveryDate);
    slots.add(`${offset}:${item.slot}`);
  }
  if (dates.size !== 7 || slots.size !== 35 || Date.parse(order.endDate) !== start + 6 * 86400000)
    throw new ServiceUnavailableError('Zamówienie nie obejmuje siedmiu pełnych dni');
  if (
    subtotal !== order.subtotalPln ||
    subtotal + order.deliveryFeePln - order.discountPln !== order.totalPln ||
    (order.discountPln > 0 && subtotal - order.discountPln < MIN_PAYABLE_TOTAL_PLN)
  )
    throw new ServiceUnavailableError('Kwota zamówienia nie zgadza się z pozycjami');
}

function assertLeadTime(order: Order, now: Date) {
  if (Date.parse(order.startDate) < now.getTime() + 48 * 3600000)
    throw new ValidationError(
      'Pierwsza dostawa musi być co najmniej 48 godzin od rozpoczęcia płatności',
    );
}

function returnUrl(base: string, orderId: string, success = false) {
  const url = new URL(base);
  url.searchParams.set('orderId', orderId);
  if (success) url.searchParams.set('session_id', '{CHECKOUT_SESSION_ID}');
  return url.toString().replace('%7BCHECKOUT_SESSION_ID%7D', '{CHECKOUT_SESSION_ID}');
}

function createRequest(
  order: Order,
  paymentId: string,
  config: PaymentsConfig,
  expiresAt: number,
  recurringConsent?: RecurringConsent,
): Stripe.Checkout.SessionCreateParams {
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] =
    order.discountPln > 0
      ? [
          {
            quantity: 1,
            price_data: {
              currency: 'pln',
              unit_amount: order.subtotalPln - order.discountPln,
              product_data: { name: 'Tygodniowy plan posiłków po rabacie' },
            },
          },
        ]
      : order.items.map((item) => ({
          quantity: item.quantity,
          price_data: {
            currency: 'pln',
            unit_amount: item.unitPricePln,
            product_data: {
              name: `${item.deliveryDate.slice(0, 10)} — ${item.mealName}`.slice(0, 500),
            },
          },
        }));
  if (order.deliveryFeePln > 0)
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: 'pln',
        unit_amount: order.deliveryFeePln,
        product_data: { name: 'Dostawa' },
      },
    });
  return {
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    client_reference_id: order.id,
    metadata: { userId: order.userId, orderId: order.id, paymentId },
    payment_intent_data: {
      metadata: { userId: order.userId, orderId: order.id, paymentId },
      ...(recurringConsent ? { setup_future_usage: 'off_session' } : {}),
    },
    ...(recurringConsent ? { customer_creation: 'always' } : {}),
    success_url: returnUrl(config.successUrl, order.id, true),
    cancel_url: returnUrl(config.cancelUrl, order.id),
    expires_at: expiresAt,
    line_items: lineItems,
  };
}

async function review(
  db: PrismaClient,
  payment: Payment,
  reason: string,
  logger: CheckoutLogger,
  correlationId: string,
): Promise<never> {
  await db.payment.update({
    where: { id: payment.id },
    data: { requiresReview: true, failureReason: reason },
  });
  logger.error(
    { paymentId: payment.id, orderId: payment.orderId, reason, correlationId },
    'Checkout requires review',
  );
  throw new AppError('Płatność wymaga sprawdzenia; nie twórz kolejnej sesji', {
    statusCode: 409,
    code: 'PAYMENT_REQUIRES_REVIEW',
  });
}

export async function validateSession(
  db: PrismaClient,
  payment: Payment,
  session: Stripe.Checkout.Session,
  logger: CheckoutLogger,
  correlationId: string,
) {
  if (
    !session.id.startsWith('cs_test_') ||
    session.livemode !== false ||
    session.mode !== 'payment' ||
    session.client_reference_id !== payment.orderId ||
    session.metadata?.userId !== payment.userId ||
    (session.metadata?.paymentId !== undefined && session.metadata.paymentId !== payment.id) ||
    session.metadata?.orderId !== payment.orderId ||
    session.amount_total !== payment.amountPln ||
    session.currency !== 'pln' ||
    session.expires_at * 1000 !== payment.sessionExpiresAt.getTime() ||
    (payment.stripeSessionId && session.id !== payment.stripeSessionId)
  )
    await review(db, payment, 'STRIPE_SESSION_MISMATCH', logger, correlationId);
}

export async function checkout({
  db,
  config,
  stripe,
  orderId,
  userId,
  correlationId,
  recurringConsent,
  now = () => new Date(),
  fetchImpl = fetch,
  logger = defaultLogger,
}: {
  db: PrismaClient;
  config: PaymentsConfig;
  stripe: PaymentProvider;
  orderId: string;
  userId: string;
  correlationId: string;
  recurringConsent?: RecurringConsent;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  logger?: CheckoutLogger;
}) {
  const order = await loadOrder(config, orderId, correlationId, fetchImpl);
  // ADMIN cannot pay on behalf of another user either.
  if (order.userId !== userId) throw new ForbiddenError();
  if (order.renewalSubscriptionId) throw new ConflictError('Płatność cykliczną rozlicza scheduler');
  if (order.cancellation) throw cancellationConflict();
  if (order.status !== 'PENDING_PAYMENT')
    throw new ConflictError('Zamówienie nie oczekuje na płatność');
  assertAmountAndDays(order);
  if (recurringConsent && (!config.subscriptionCheckoutEnabled || config.stripeMock))
    throw new ConflictError('Zapisywanie zgody na odnowienia jest niedostępne');
  if (recurringConsent && new Date(order.startDate).getUTCDay() !== 1)
    throw new ValidationError('Tydzień subskrypcji musi zaczynać się w poniedziałek');
  const { payment, replayed } = await db.$transaction(async (tx) => {
    await lockCheckout(tx, orderId);
    if (await tx.checkoutClosure.findUnique({ where: { orderId } })) throw cancellationConflict();
    const previous = await tx.payment.findUnique({
      where: { orderId },
      include: { mandate: true },
    });
    if (previous) {
      if (
        previous.mandate?.termsVersion !== recurringConsent?.termsVersion ||
        previous.mandate?.maxTotalPln !== recurringConsent?.maxTotalPln
      )
        throw new ConflictError('Checkout został już rozpoczęty z innym zakresem zgody');
      return { payment: previous, replayed: true };
    }
    if (order.totalPln > MAX_ORDER_TOTAL_PLN)
      throw new ValidationError(`Maksymalna kwota zamówienia to ${MAX_ORDER_TOTAL_PLN / 100} zł`);
    const startedAt = now();
    assertLeadTime(order, startedAt);
    const id = randomUUID();
    const expiresAt = Math.floor(startedAt.getTime() / 1000) + 3600;
    const params = createRequest(order, id, config, expiresAt, recurringConsent);
    const payment = await tx.payment.create({
      data: {
        id,
        orderId,
        userId,
        amountPln: order.totalPln,
        stripeCreateKey: orderId,
        stripeApiVersion: STRIPE_API_VERSION,
        sessionCreateRequest: JSON.parse(JSON.stringify(params)),
        sessionCreateHash: intentHash(params),
        sessionExpiresAt: new Date(expiresAt * 1000),
        creationStartedAt: startedAt,
        creationRetryUntil: new Date(startedAt.getTime() + 25 * 60000),
        mandate: recurringConsent
          ? {
              create: {
                termsVersion: recurringConsent.termsVersion,
                maxTotalPln: recurringConsent.maxTotalPln,
                consentedAt: startedAt,
              },
            }
          : undefined,
      },
    });
    return { payment, replayed: false };
  });
  if (payment.userId !== userId) throw new ForbiddenError();
  if (
    payment.amountPln !== order.totalPln ||
    payment.currency !== order.currency ||
    intentHash(payment.sessionCreateRequest) !== payment.sessionCreateHash
  )
    await review(db, payment, 'CHECKOUT_INTENT_MISMATCH', logger, correlationId);
  if (payment.requiresReview)
    throw new AppError('Płatność wymaga sprawdzenia', {
      statusCode: 409,
      code: 'PAYMENT_REQUIRES_REVIEW',
    });
  if (!['CREATED', 'PROCESSING'].includes(payment.status))
    throw new ConflictError('Płatność nie ma otwartej sesji');

  let session: Stripe.Checkout.Session;
  const knownId = payment.stripeSessionId;
  if (!knownId) {
    if (now().getTime() >= payment.creationRetryUntil.getTime())
      await review(db, payment, 'CHECKOUT_CREATION_RETRY_WINDOW_ENDED', logger, correlationId);
    assertLeadTime(order, now());
  }
  try {
    const options = { apiVersion: payment.stripeApiVersion, timeout: 4000, maxNetworkRetries: 0 };
    session = knownId
      ? await stripe.retrieve(knownId, {}, options)
      : await stripe.create(
          payment.sessionCreateRequest as unknown as Stripe.Checkout.SessionCreateParams,
          {
            ...options,
            idempotencyKey: payment.stripeCreateKey,
          },
        );
  } catch {
    // Never log SDK errors: they may embed request bodies, headers or Checkout URLs.
    logger.warn(
      { paymentId: payment.id, orderId, correlationId },
      'Stripe Checkout temporarily unavailable',
    );
    throw new ServiceUnavailableError('Nie można teraz otworzyć płatności. Spróbuj ponownie');
  }
  await validateSession(db, payment, session, logger, correlationId);
  if (!knownId) {
    const changed = await db.payment.updateMany({
      where: { id: payment.id, OR: [{ stripeSessionId: null }, { stripeSessionId: session.id }] },
      data: {
        stripeSessionId: session.id,
        stripePaymentIntentId:
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent?.id,
      },
    });
    if (changed.count !== 1)
      await review(db, payment, 'STRIPE_SESSION_ID_CONFLICT', logger, correlationId);
  }
  // An expired date alone never confirms expiration or cancels the order.
  if (await db.checkoutClosure.findUnique({ where: { orderId } })) throw cancellationConflict();
  if (
    session.status !== 'open' ||
    session.payment_status !== 'unpaid' ||
    session.expires_at * 1000 <= now().getTime()
  )
    throw new AppError('Sesja jest zamknięta lub oczekuje na uzgodnienie statusu', {
      statusCode: 409,
      code: 'PAYMENT_SESSION_NOT_OPEN',
    });
  let url: URL;
  try {
    url = new URL(session.url ?? '');
  } catch {
    throw new ServiceUnavailableError('Brak adresu sesji Stripe');
  }
  const validDestination = config.stripeMock
    ? url.origin === MOCK_CHECKOUT_ORIGIN && url.pathname === `/sessions/${session.id}`
    : url.hostname === 'checkout.stripe.com';
  if (url.protocol !== 'https:' || !validDestination || url.username || url.password)
    throw new ServiceUnavailableError('Nieprawidłowy adres sesji Stripe');
  logger.info(
    { paymentId: payment.id, orderId, amountPln: payment.amountPln, correlationId, replayed },
    'Checkout session ready',
  );
  return {
    replayed: replayed || Boolean(knownId),
    data: {
      paymentId: payment.id,
      orderId,
      sessionId: session.id,
      url: url.toString(),
      amountPln: payment.amountPln,
      currency: payment.currency,
      sessionExpiresAt: payment.sessionExpiresAt,
    },
  };
}
