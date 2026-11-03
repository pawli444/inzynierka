import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
const key = (secret: string) => createHash('sha256').update(`nutriplan-email:${secret}`).digest();
export function encryptResetToken(token: string, secret: string): string {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(secret), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((value) => value.toString('base64url')).join('.');
}
export function decryptResetToken(value: string, secret: string): string {
  const [iv, tag, encrypted] = value.split('.').map((part) => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key(secret), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
