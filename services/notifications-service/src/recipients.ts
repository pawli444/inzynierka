import { z } from 'zod';

export interface RecipientSource {
  serviceToken: string;
  usersUrl: string;
  fetchImpl?: typeof fetch;
}

export async function loadInternal(
  source: Pick<RecipientSource, 'serviceToken' | 'fetchImpl'>,
  origin: string,
  path: string,
) {
  const response = await (source.fetchImpl ?? fetch)(new URL(path, origin), {
    headers: { 'X-Service-Token': source.serviceToken },
    signal: AbortSignal.timeout(4000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Recipient dependency unavailable');
  return (await response.json()).data;
}

export async function findRecipient(source: RecipientSource, userId: string) {
  const contact = await loadInternal(source, source.usersUrl, `/internal/users/${userId}/contact`);
  if (contact === null) return null;
  const recipient = z
    .object({ id: z.uuid(), email: z.email(), firstName: z.string().min(1).max(200) })
    .parse(contact);
  if (recipient.id !== userId) throw new Error('Recipient identity mismatch');
  return recipient;
}
