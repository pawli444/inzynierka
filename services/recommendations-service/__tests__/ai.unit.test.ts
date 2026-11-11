import { createGroqProvider } from '../src/ai/groq.ts';
import { advisorMessages, redactPersonalData, safeNutritionContext } from '../src/ai/context.ts';

it('sends the configured model, retries one transient failure and returns usage', async () => {
  const bodies: unknown[] = [];
  let calls = 0;
  const provider = createGroqProvider({
    apiKey: 'test-key',
    model: 'configured-model',
    fetchImpl: (async (_url, options) => {
      bodies.push(JSON.parse(String(options?.body)));
      calls++;
      return calls === 1
        ? new Response('{}', { status: 503 })
        : Response.json({
            choices: [{ message: { content: 'Białko wspiera cel.' } }],
            usage: { total_tokens: 27 },
          });
    }) as typeof fetch,
  });
  const reply = await provider.complete([{ role: 'user', content: 'Dlaczego tyle białka?' }]);
  expect(calls).toBe(2);
  expect(reply.tokensUsed).toBe(27);
  expect(bodies[1]).toMatchObject({ model: 'configured-model', max_completion_tokens: 700 });
});

it('does not retry authentication errors and bounds a provider timeout', async () => {
  let calls = 0;
  const failed = createGroqProvider({
    apiKey: 'test',
    fetchImpl: (async () => {
      calls++;
      return new Response('{}', { status: 401 });
    }) as typeof fetch,
  });
  await expect(failed.complete([])).rejects.toMatchObject({ statusCode: 503 });
  expect(calls).toBe(1);
  const timeout = createGroqProvider({
    apiKey: 'test',
    timeoutMs: 20,
    fetchImpl: ((_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      })) as typeof fetch,
  });
  await expect(timeout.complete([])).rejects.toMatchObject({ statusCode: 503 });
});

it('keeps account data and identifiers out of the controlled prompt and redacts common free-text identifiers', () => {
  const profile = {
    userId: 'account-secret',
    email: 'private@example.com',
    firstName: 'Jan',
    address: 'Private Street',
    goal: 'MUSCLE_GAIN',
    targetProteinG: 150,
    tdee: 2800,
    restrictions: [{ type: 'ALLERGEN', value: 'MILK' }],
  };
  const messages = advisorMessages(
    safeNutritionContext(profile),
    [],
    'Nazywam się Jan Kowalski; e-mail private@example.com, telefon 123 456 789, PESEL 12345678901',
  );
  const raw = JSON.stringify(messages);
  for (const forbidden of [
    'account-secret',
    'private@example.com',
    'Private Street',
    'Jan Kowalski',
    '123 456 789',
    '12345678901',
  ])
    expect(raw).not.toContain(forbidden);
  expect(messages[0].content).toContain('MUSCLE_GAIN');
  expect(messages[0].content).toContain('150');
  expect(redactPersonalData('ul. Kwiatowa 12, https://private.example')).not.toContain('Kwiatowa');
});

it('keeps at most ten history messages plus the system and current question', () => {
  const history = Array.from({ length: 20 }, () => ({ role: 'user' as const, content: 'Białko?' }));
  expect(advisorMessages({}, history, 'Kalorie?')).toHaveLength(12);
});
