import { afterEach, expect, it, vi } from 'vitest';
import type { AxiosResponse } from 'axios';
import { sendAdvisorMessage } from './advisor';
import { api } from './http';

const reply = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'ASSISTANT',
  content: 'Błonnik występuje w warzywach.\n\nOdpowiedź ma charakter informacyjny.',
  createdAt: '2026-11-25T06:00:00.000Z',
  ordinal: 1,
};

function mockStream(...frames: object[]) {
  const bytes = new TextEncoder().encode(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''),
  );
  const data = new ReadableStream({
    start(controller) {
      // Force UTF-8 characters, JSON and frame separators across read boundaries.
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  return vi.spyOn(api, 'post').mockResolvedValue({
    data,
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  } as AxiosResponse);
}

afterEach(() => vi.restoreAllMocks());

it('reads split frames and returns the stored message', async () => {
  const [first, second] = reply.content.split(/(?<=\n\n)/);
  const post = mockStream(
    { type: 'processing' },
    { type: 'delta', text: first },
    { type: 'delta', text: second },
    { type: 'message', data: reply },
  );
  const onDelta = vi.fn();
  await expect(
    sendAdvisorMessage({ id: reply.id, content: 'Co to błonnik?', onDelta }),
  ).resolves.toEqual(reply);
  expect(onDelta.mock.calls).toEqual([[first], [second]]);
  expect(post).toHaveBeenCalledWith(
    `/ai/conversations/${reply.id}/messages`,
    { content: 'Co to błonnik?' },
    expect.objectContaining({ headers: { Accept: 'text/event-stream' }, adapter: 'fetch' }),
  );
});

it('reports a provider error from the stream using the existing error format', async () => {
  mockStream({ type: 'processing' }, { type: 'error', status: 503, code: 'SERVICE_UNAVAILABLE' });
  await expect(
    sendAdvisorMessage({ id: reply.id, content: 'Co to błonnik?' }),
  ).rejects.toMatchObject({
    response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } },
  });
});

it('rejects a connection that closes without the stored reply', async () => {
  mockStream({ type: 'processing' }, { type: 'delta', text: 'Przejściowy fragment' });
  await expect(sendAdvisorMessage({ id: reply.id, content: 'Co to błonnik?' })).rejects.toThrow(
    'Advisor stream ended without a reply',
  );
});
