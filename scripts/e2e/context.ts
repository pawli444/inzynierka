import { readFileSync } from 'node:fs';

export interface BrowserContext {
  wsEndpoint: string;
  controlUrl: string;
  controlToken: string;
  admin: { email: string; password: string };
  rehearsal?: { courierId: string; inboxUrl: string };
}

export function readBrowserContext(): BrowserContext {
  if (!process.env.NUTRIPLAN_E2E_CONTEXT) throw new Error('Use npm run test:e2e');
  return JSON.parse(readFileSync(process.env.NUTRIPLAN_E2E_CONTEXT, 'utf8'));
}
