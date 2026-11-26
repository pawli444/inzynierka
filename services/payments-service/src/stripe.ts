import Stripe from 'stripe';

// Persist this version with the intent so deployments do not alter a retry's contract.
export const STRIPE_API_VERSION = '2026-10-28.endive' as const;
export interface PaymentProvider {
  paymentIntents?: Pick<Stripe['paymentIntents'], 'create' | 'retrieve' | 'confirm' | 'cancel'>;
  expire?(
    id: string,
    params?: Stripe.Checkout.SessionExpireParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Checkout.Session>;
  refunds?: {
    create(
      params: Stripe.RefundCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Refund>;
    retrieve(
      id: string,
      params?: Stripe.RefundRetrieveParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Refund>;
  };
  create(
    params: Stripe.Checkout.SessionCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Checkout.Session>;
  retrieve(
    id: string,
    params?: Stripe.Checkout.SessionRetrieveParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Checkout.Session>;
}
export function createStripeProvider(secretKey: string): PaymentProvider {
  const client = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 4000,
    maxNetworkRetries: 0,
    telemetry: false,
  });
  return {
    create: (params, options) => client.checkout.sessions.create(params, options),
    retrieve: (id, params, options) => client.checkout.sessions.retrieve(id, params, options),
    expire: (id, params, options) => client.checkout.sessions.expire(id, params, options),
    refunds: client.refunds,
    paymentIntents: client.paymentIntents,
  };
}

export { createStripeProvider as createStripeClient };
