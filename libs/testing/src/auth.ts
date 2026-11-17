import { issueAccessToken } from '@nutriplan/common';
import { randomUUID } from 'node:crypto';

// Synthetic signing material for isolated tests, unrelated to application secrets.
export const testJwtSecret = Array.from({ length: 4 }, () => 'isolated-fixture').join('-');
export function authToken(
  role: 'CLIENT' | 'ADMIN' | 'COURIER' = 'CLIENT',
  id: string = randomUUID(),
  secret = testJwtSecret,
) {
  return issueAccessToken({ id, role }, secret);
}
