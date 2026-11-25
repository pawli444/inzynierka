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
