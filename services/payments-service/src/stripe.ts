import Stripe from 'stripe';

// Persist this version with the intent so deployments do not alter a retry's contract.
export const STRIPE_API_VERSION = '2026-10-28.endive' as const;
export type CheckoutClient = Pick<Stripe['checkout']['sessions'], 'create' | 'retrieve'>;

export function createStripeClient(secretKey: string): CheckoutClient {
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 4000,
    maxNetworkRetries: 0,
    telemetry: false,
  }).checkout.sessions;
}
