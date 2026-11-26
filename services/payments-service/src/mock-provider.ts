import { createHash } from 'node:crypto';
import type Stripe from 'stripe';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '@nutriplan/common';
import type { PaymentProvider } from './stripe.ts';
import type { StripeObservation } from './webhook.ts';

export const MOCK_CHECKOUT_ORIGIN = 'https://checkout.mock.invalid';
export const mockOutcomes = ['success', 'declined', 'timeout', 'expired'] as const;
type MockOutcome = (typeof mockOutcomes)[number];

export class MockProvider implements PaymentProvider {
  readonly #sessions = new Map<string, Stripe.Checkout.Session>();
  readonly #refunds = new Map<string, Stripe.Refund>();
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  async create(params: Stripe.Checkout.SessionCreateParams, options?: Stripe.RequestOptions) {
    if (
      !options?.idempotencyKey ||
      !params.expires_at ||
      !params.client_reference_id ||
      !params.metadata
    )
      throw new Error('Incomplete test checkout intent');
    const key = createHash('sha256').update(options.idempotencyKey).digest('hex');
    const id = `cs_test_mock_${key}`;
    if (!this.#sessions.has(id)) {
      const amount =
        params.line_items?.reduce(
          (sum, line) => sum + (line.price_data?.unit_amount ?? 0) * (line.quantity ?? 1),
          0,
        ) ?? 0;
      this.#sessions.set(id, {
        id,
        object: 'checkout.session',
        mode: 'payment',
        status: 'open',
        payment_status: 'unpaid',
        url: `${MOCK_CHECKOUT_ORIGIN}/sessions/${id}`,
        client_reference_id: params.client_reference_id,
        amount_total: amount,
        currency: 'pln',
        expires_at: params.expires_at,
        metadata: params.metadata,
        payment_intent: `pi_mock_${key}`,
        livemode: false,
      } as Stripe.Checkout.Session);
    }
    return this.retrieve(id);
  }

  async retrieve(id: string) {
    return structuredClone(this.#session(id));
  }

  async expire(id: string) {
    const session = this.#session(id);
    if (session.status !== 'open') throw new ConflictError('Sesja nie jest otwarta');
    session.status = 'expired';
    return structuredClone(session);
  }

  readonly refunds: NonNullable<PaymentProvider['refunds']> = {
    create: async (params, options) => {
      if (!options?.idempotencyKey || !params.amount || !params.payment_intent)
        throw new Error('Incomplete test refund request');
      const id = `re_mock_${createHash('sha256').update(options.idempotencyKey).digest('hex')}`;
      const previous = this.#refunds.get(id);
      if (previous) {
        if (previous.amount !== params.amount || previous.payment_intent !== params.payment_intent)
          throw new ConflictError('Dane testowego zwrotu się zmieniły');
        return structuredClone(previous);
      }
      const session = [...this.#sessions.values()].find(
        (value) =>
          value.payment_intent === params.payment_intent && value.payment_status === 'paid',
      );
      if (!session?.amount_total) throw new ConflictError('Brak opłaconej sesji testowej');
      const refunded = [...this.#refunds.values()]
        .filter((value) => value.payment_intent === params.payment_intent)
        .reduce((sum, value) => sum + value.amount, 0);
      if (params.amount > session.amount_total - refunded)
        throw new ConflictError('Zwrot przekracza kwotę testowej płatności');
      const refund = {
        id,
        object: 'refund',
        payment_intent: params.payment_intent,
        amount: params.amount,
        currency: 'pln',
        metadata: params.metadata ?? {},
        status: 'succeeded',
      } as Stripe.Refund;
      this.#refunds.set(id, refund);
      return structuredClone(refund);
    },
    retrieve: async (id) => {
      const refund = this.#refunds.get(id);
      if (!refund) throw new NotFoundError('Testowy zwrot nie istnieje');
      return structuredClone(refund);
    },
  };

  observe(id: string, userId: string, outcome: MockOutcome): StripeObservation {
    const session = this.#session(id);
    if (session.metadata?.userId !== userId) throw new ForbiddenError();
    if (outcome === 'timeout') throw new ServiceUnavailableError('Symulowany timeout płatności');
    const status = outcome === 'success' ? 'complete' : outcome === 'expired' ? 'expired' : 'open';
    if (session.status !== 'open' && session.status !== status)
      throw new ConflictError('Testowa sesja ma już inny stan końcowy');
    session.status = status;
    session.payment_status = status === 'complete' ? 'paid' : 'unpaid';
    const event = {
      id: `evt_mock_${id}_${outcome}`,
      created: Math.floor(this.#now().getTime() / 1000),
      livemode: false,
    };
    if (outcome === 'declined')
      return {
        ...event,
        type: 'payment_intent.payment_failed',
        data: {
          object: {
            id: session.payment_intent,
            object: 'payment_intent',
            amount: session.amount_total,
            currency: session.currency,
            metadata: session.metadata,
          } as Stripe.PaymentIntent,
        },
      };
    return {
      ...event,
      type: outcome === 'expired' ? 'checkout.session.expired' : 'checkout.session.completed',
      data: { object: structuredClone(session) },
    };
  }

  #session(id: string) {
    const session = this.#sessions.get(id);
    if (!session) throw new NotFoundError('Testowa sesja płatności nie istnieje');
    if (session.status === 'open' && session.expires_at * 1000 <= this.#now().getTime())
      session.status = 'expired';
    return session;
  }
}
