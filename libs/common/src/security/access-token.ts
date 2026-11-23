import jwt from 'jsonwebtoken';
import { randomUUID, createPublicKey, createSecretKey, type KeyObject } from 'node:crypto';
export const ACCESS_TOKEN_ISSUER = 'nutriplan-users';
export const ACCESS_TOKEN_AUDIENCE = 'nutriplan-api';
export const ACCESS_TOKEN_TTL_SECONDS = 900;
const roles = ['CLIENT', 'ADMIN', 'COURIER'];
const skewSeconds = 5;
// Keep only the last configured key, never tokens or verification results.
let parsedKey: { secret: string; key: KeyObject } | undefined;
function verificationKey(secret: string): KeyObject {
  if (typeof secret !== 'string' || !secret) throw new TypeError('JWT secret is required');
  if (parsedKey?.secret === secret) return parsedKey.key;
  let key: KeyObject;
  try {
    // Preserve jsonwebtoken's key-type checks (a public PEM must not become an HMAC secret).
    key = createPublicKey(secret);
  } catch {
    key = createSecretKey(Buffer.from(secret));
  }
  parsedKey = { secret, key };
  return key;
}
export function issueAccessToken(user: { id: string; role: string }, secret: string) {
  if (!user.id || user.id.length > 128 || !roles.includes(user.role))
    throw new TypeError('Invalid access token identity');
  return jwt.sign({ role: user.role }, secret, {
    algorithm: 'HS256',
    subject: user.id,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    issuer: ACCESS_TOKEN_ISSUER,
    audience: ACCESS_TOKEN_AUDIENCE,
    jwtid: randomUUID(),
  });
}
export function verifyAccessToken(token: string, secret: string) {
  const payload = jwt.verify(token, verificationKey(secret), {
    algorithms: ['HS256'],
    issuer: ACCESS_TOKEN_ISSUER,
    audience: ACCESS_TOKEN_AUDIENCE,
    maxAge: ACCESS_TOKEN_TTL_SECONDS,
    clockTolerance: skewSeconds,
  });
  const now = Math.floor(Date.now() / 1000);
  if (
    typeof payload === 'string' ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    payload.sub.length > 128 ||
    typeof payload.role !== 'string' ||
    !roles.includes(payload.role) ||
    typeof payload.jti !== 'string' ||
    !payload.jti ||
    payload.jti.length > 128 ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp) ||
    payload.iat! > now + skewSeconds ||
    payload.exp! <= payload.iat! ||
    payload.exp! - payload.iat! > ACCESS_TOKEN_TTL_SECONDS
  )
    throw new Error('Invalid access token claims');
  return { id: payload.sub, role: payload.role };
}
