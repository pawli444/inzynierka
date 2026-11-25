import Stripe from 'stripe';

// Persist this version with the intent so deployments do not alter a retry's contract.
export const STRIPE_API_VERSION = '2026-10-28.endive' as const;
export interface PaymentProvider {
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
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 4000,
    maxNetworkRetries: 0,
    telemetry: false,
  }).checkout.sessions;
}

export { createStripeProvider as createStripeClient };
