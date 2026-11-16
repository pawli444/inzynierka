import request from 'supertest';
import { Router } from 'express';
import { gzipSync } from 'node:zlib';
import { createUsersApp } from '../../../../services/users-service/src/app.ts';
const router = Router();
router.post('/echo', (req, res) => res.json(req.body));
const app = createUsersApp({
  config: { allowedOrigins: [], jsonBodyLimit: '100kb' },
  authRouter: router,
  logger: { info() {}, error() {} },
});
it.each([
  [{ 'Content-Type': 'application/json; charset=invalid-charset' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
  [
    { 'Content-Type': 'application/json', 'Content-Encoding': 'unsupported' },
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  ],
  [{ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, 400, 'VALIDATION_ERROR'],
  [{ 'Content-Type': 'application/json', 'Content-Encoding': 'deflate' }, 400, 'VALIDATION_ERROR'],
])(
  'turns malformed transport input into a controlled client error',
  async (headers, status, code) => {
    const response = await request(app).post('/echo').set(headers).send('{}');
    expect(response.status).toBe(status);
    expect(response.body.error.code).toBe(code);
    expect(JSON.stringify(response.body)).not.toMatch(
      /stack|zlib|invalid-charset|unsupported charset/i,
    );
  },
);
it('continues to decode valid gzipped JSON', async () => {
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No compression test port');
    const response = await fetch(`http://127.0.0.1:${address.port}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body: gzipSync(Buffer.from('{"safe":true}')),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ safe: true });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
