import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import nodemailer from 'nodemailer';
import {
  mockStripeSession,
  mockGroqReply,
  mockOrsMatrix,
  smtpAcknowledgement,
} from '../src/providers.ts';
import { createStripeClient } from '../../../services/payments-service/src/stripe.ts';
import { createGroqProvider } from '../../../services/recommendations-service/src/ai/groq.ts';
import { OrsClient } from '../../../services/delivery-service/src/ors-client.ts';
import { loadOrsConfig } from '../../../services/delivery-service/src/ors-config.ts';
import { SendGridTransport } from '../../../services/notifications-service/src/mail.ts';

it('intercepts real Stripe SDK and native fetch calls without contacting their providers', async () => {
  mockStripeSession({
    id: 'cs_test_fixture',
    object: 'checkout.session',
    url: 'https://checkout.stripe.com/fixture',
  });
  const stripe = createStripeClient('sk_test_' + randomUUID());
  expect((await stripe.create({ mode: 'payment', line_items: [] })).id).toBe('cs_test_fixture');
  mockGroqReply('Lokalna odpowiedź');
  expect(
    (
      await createGroqProvider({ apiKey: randomUUID() }).complete([
        { role: 'user', content: 'Test' },
      ])
    ).text,
  ).toBe('Lokalna odpowiedź');
  mockOrsMatrix(
    [
      [0, 100],
      [100, 0],
    ],
    [
      [0, 20],
      [20, 0],
    ],
  );
  const ors = new OrsClient(loadOrsConfig({ ORS_API_KEY: randomUUID() }), {
    eval: async () => 0,
  } as unknown as Redis);
  expect(
    (
      await ors.matrix([
        [21, 52],
        [21.01, 52.01],
      ])
    ).durations,
  ).toEqual([
    [0, 20],
    [20, 0],
  ]);
});
it('blocks an unmocked external fetch before it can leave the test', async () => {
  await expect(fetch('https://unmocked.example.test/must-not-send')).rejects.toMatchObject({
    cause: expect.objectContaining({ message: 'External socket blocked by the test environment' }),
  });
});
it('replaces the actual SendGrid SMTP client while checking TLS and its acknowledgement', async () => {
  const fixture = smtpAcknowledgement();
  const spy = jest
    .spyOn(nodemailer, 'createTransport')
    .mockReturnValue(fixture as unknown as ReturnType<typeof nodemailer.createTransport>);
  try {
    const key = randomUUID();
    const transport = new SendGridTransport({
      SENDGRID_API_KEY: key,
      EMAIL_FROM: 'sender@example.test',
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.sendgrid.net',
        port: 587,
        requireTLS: true,
        auth: { user: 'apikey', pass: key },
      }),
    );
    const result = await transport.send({
      to: 'recipient@example.test',
      subject: 'Test',
      text: 'Hello',
    });
    expect(result.providerId).toBe('250 test acknowledgement');
    expect(fixture.messages).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});
