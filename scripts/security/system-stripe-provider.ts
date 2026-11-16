/** Test-only Stripe HTTP fixture. Never referenced by production application code. */
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const sessions = new Map<string, Record<string, unknown>>();
const intents = new Map<string, string>();
const dir = process.env.FIXTURE_CERT_DIR ?? '/run/provider-certs';
if (!process.env.FIXTURE_STRIPE_KEY || !process.env.FIXTURE_CONTROL_TOKEN)
  throw new Error('Missing isolated fixture configuration');
createServer(
  { key: readFileSync(dir + '/privkey.pem'), cert: readFileSync(dir + '/fullchain.pem') },
  async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const url = new URL(req.url ?? '/', 'https://api.stripe.com');
    if (url.pathname === '/health') {
      res.end('{"status":"ok"}');
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (url.pathname === '/fixture/complete' && req.method === 'POST') {
      if (req.headers['x-fixture-token'] !== process.env.FIXTURE_CONTROL_TOKEN) {
        res.writeHead(403);
        res.end('{}');
        return;
      }
      const session = sessions.get(JSON.parse(body).sessionId);
      if (!session) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      Object.assign(session, {
        status: 'complete',
        payment_status: 'paid',
        payment_intent: {
          id: 'pi_test_' + randomUUID(),
          latest_charge: {
            id: 'ch_test_' + randomUUID(),
            payment_method_details: { card: { brand: 'visa', last4: '4242' } },
          },
        },
      });
      res.end(JSON.stringify(session));
      return;
    }
    if (req.headers.authorization !== `Bearer ${process.env.FIXTURE_STRIPE_KEY}`) {
      res.writeHead(401);
      res.end('{}');
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/checkout/sessions/')) {
      const session = sessions.get(url.pathname.split('/').at(-1)!);
      res.writeHead(session ? 200 : 404);
      res.end(JSON.stringify(session ?? {}));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const key = String(req.headers['idempotency-key'] ?? '');
      const previous = intents.get(key);
      if (previous) {
        res.end(JSON.stringify(sessions.get(previous)));
        return;
      }
      const params = new URLSearchParams(body);
      let amount = 0;
      for (let i = 0; params.has(`line_items[${i}][quantity]`); i++)
        amount +=
          Number(params.get(`line_items[${i}][quantity]`)) *
          Number(params.get(`line_items[${i}][price_data][unit_amount]`));
      const session = {
        id: 'cs_test_' + randomUUID().replaceAll('-', ''),
        object: 'checkout.session',
        livemode: false,
        mode: 'payment',
        client_reference_id: params.get('client_reference_id'),
        metadata: Object.fromEntries(
          ['userId', 'orderId', 'paymentId'].map((key) => [key, params.get(`metadata[${key}]`)]),
        ),
        amount_total: amount,
        currency: 'pln',
        expires_at: Number(params.get('expires_at')),
        status: 'open',
        payment_status: 'unpaid',
        payment_intent: null,
        url: 'https://checkout.stripe.com/c/pay/system-fixture',
      };
      sessions.set(session.id, session);
      intents.set(key, session.id);
      res.end(JSON.stringify(session));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  },
).listen(443, '0.0.0.0');
