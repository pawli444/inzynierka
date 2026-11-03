import { encryptResetToken, decryptResetToken } from '../src/security/email-secrets.ts';
it('encrypts reset material with a random nonce and rejects tampering or a different key', () => {
  const token = 'a'.repeat(64),
    secret = 'test-service-token-0123456789abcdef';
  const first = encryptResetToken(token, secret),
    second = encryptResetToken(token, secret);
  expect(first).not.toBe(second);
  expect(first).not.toContain(token);
  expect(decryptResetToken(first, secret)).toBe(token);
  expect(() => decryptResetToken(first, 'other-secret')).toThrow();
  const parts = first.split('.');
  parts[2] = Buffer.alloc(64, 0).toString('base64url');
  expect(() => decryptResetToken(parts.join('.'), secret)).toThrow();
});
