import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createHmac, randomUUID } from 'node:crypto';
import { authenticate } from '../../src/middleware/auth.ts';
import { issueAccessToken } from '../../src/security/access-token.ts';
import { createErrorHandler } from '../../src/errors.ts';
const secret = 'audit-secret-at-least-thirty-two-characters';
const app = express();
app.get('/private', authenticate({ secret }), (req, res) => res.json(req.user));
app.use(createErrorHandler());
function claims() {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: 'owner-fixture',
    role: 'CLIENT',
    iss: 'nutriplan-users',
    aud: 'nutriplan-api',
    iat: now,
    exp: now + 900,
    jti: randomUUID(),
  } as Record<string, unknown>;
}
// Independent signing avoids testing malformed claims through the production issuer.
function signed(payload: Record<string, unknown>, key = secret, algorithm = 'HS256') {
  const head = Buffer.from(JSON.stringify({ alg: algorithm, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${head}.${body}`;
  const signature =
    algorithm === 'none'
      ? ''
      : createHmac(algorithm === 'HS384' ? 'sha384' : 'sha256', key)
          .update(input)
          .digest('base64url');
  return `${input}.${signature}`;
}
it('accepts independently signed complete claims and issues unique bounded tokens', async () => {
  await request(app)
    .get('/private')
    .auth(signed(claims()), { type: 'bearer' })
    .expect(200)
    .expect({ id: 'owner-fixture', role: 'CLIENT' });
  const first = issueAccessToken({ id: 'owner-fixture', role: 'COURIER' }, secret);
  const second = issueAccessToken({ id: 'owner-fixture', role: 'COURIER' }, secret);
  const decoded = jwt.verify(first, secret, {
    algorithms: ['HS256'],
    issuer: 'nutriplan-users',
    audience: 'nutriplan-api',
  }) as jwt.JwtPayload;
  expect(decoded.exp! - decoded.iat!).toBe(900);
  expect(decoded.jti).not.toBe((jwt.decode(second) as jwt.JwtPayload).jti);
  await request(app).get('/private').auth(first, { type: 'bearer' }).expect(200);
});
it.each(['none', 'HS384'])('rejects an otherwise complete token with alg %s', async (algorithm) => {
  await request(app)
    .get('/private')
    .auth(signed(claims(), secret, algorithm), { type: 'bearer' })
    .expect(401);
});
it('rejects a wrong key and role changes that preserve the original signature', async () => {
  await request(app)
    .get('/private')
    .auth(signed(claims(), 'different-key'), { type: 'bearer' })
    .expect(401);
  const original = signed(claims()).split('.');
  const forged = JSON.parse(Buffer.from(original[1], 'base64url').toString());
  forged.role = 'ADMIN';
  original[1] = Buffer.from(JSON.stringify(forged)).toString('base64url');
  await request(app).get('/private').auth(original.join('.'), { type: 'bearer' }).expect(401);
});
it.each(['sub', 'role', 'iss', 'aud', 'iat', 'exp', 'jti'])(
  'requires the %s claim even with a correct signature',
  async (key) => {
    const payload = claims();
    delete payload[key];
    await request(app).get('/private').auth(signed(payload), { type: 'bearer' }).expect(401);
  },
);
it.each([
  ['wrong issuer', { iss: 'different-service' }],
  ['wrong audience', { aud: 'different-api' }],
  ['unknown role', { role: 'SUPER_ADMIN' }],
  ['empty subject', { sub: '' }],
  ['empty nonce', { jti: '' }],
  ['string issued time', { iat: '123' }],
  ['fractional expiry', { exp: Math.floor(Date.now() / 1000) + 899.5 }],
  [
    'expired',
    { iat: Math.floor(Date.now() / 1000) - 1000, exp: Math.floor(Date.now() / 1000) - 100 },
  ],
  [
    'issued in future',
    { iat: Math.floor(Date.now() / 1000) + 60, exp: Math.floor(Date.now() / 1000) + 960 },
  ],
  ['excess lifetime', { exp: Math.floor(Date.now() / 1000) + 3600 }],
])('rejects correctly signed %s claims', async (_label, patch) => {
  await request(app)
    .get('/private')
    .auth(signed({ ...claims(), ...patch }), { type: 'bearer' })
    .expect(401);
});
