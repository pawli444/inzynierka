/** Real local SMTP inbox inspection, shared by integration tests only. */
const origin = () => `http://localhost:${process.env.TEST_MAILHOG_PORT ?? '8026'}`;
async function inboxJson(path: string) {
  const response = await fetch(origin() + path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Mailpit API returned ${response.status}`);
  return response.json();
}
export interface InboxSummary {
  ID: string;
  MessageID: string;
  To: { Address: string; Name: string }[];
}
export async function inboxMessages(): Promise<InboxSummary[]> {
  const data = await inboxJson('/api/v1/messages?limit=100');
  if (!Array.isArray(data.messages)) throw new Error('Invalid Mailpit inbox response');
  return data.messages;
}
export async function inboxMessage(
  id: string,
): Promise<InboxSummary & { Text: string; HTML: string }> {
  return inboxJson(`/api/v1/message/${encodeURIComponent(id)}`);
}
export async function inboxRaw(id: string) {
  const response = await fetch(`${origin()}/api/v1/message/${encodeURIComponent(id)}/raw`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Mailpit raw API returned ${response.status}`);
  return response.text();
}
