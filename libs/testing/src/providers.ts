import nock from 'nock';
function activate() {
  if (!nock.isActive()) nock.activate();
}
export const mockStripeSession = (session: Record<string, unknown>) => {
  activate();
  return nock('https://api.stripe.com').post('/v1/checkout/sessions').reply(200, session);
};
export const mockGroqReply = (text = 'Odpowiedź lokalnego testu') => {
  activate();
  return nock('https://api.groq.com')
    .post('/openai/v1/chat/completions')
    .reply(200, { choices: [{ message: { content: text } }], usage: { total_tokens: 12 } });
};
export const mockOrsMatrix = (distances: number[][], durations: number[][]) => {
  activate();
  return nock('https://api.heigit.org')
    .post('/openrouteservice/v2/matrix/driving-car')
    .reply(200, { distances, durations });
};

/** SendGrid is SMTP in this app: replace Nodemailer's client, not a fictional REST API. */
export function smtpAcknowledgement() {
  const messages: unknown[] = [];
  return {
    messages,
    async sendMail(message: unknown) {
      messages.push(structuredClone(message));
      return {
        accepted: ['fixture@example.test'],
        rejected: [],
        response: '250 test acknowledgement',
        messageId: 'test-message',
      };
    },
  };
}
