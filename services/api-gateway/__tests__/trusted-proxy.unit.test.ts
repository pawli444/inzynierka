import express from 'express';
import request from 'supertest';
import { parseTrustedProxyIps, trustedProxy } from '../src/trusted-proxy.ts';

it.each(['*', '0.0.0.0/0', 'proxy.example'])(
  'rejects broad or ambiguous proxy trust: %s',
  (value) => {
    expect(() => parseTrustedProxyIps(value)).toThrow('exact IP');
  },
);
it('normalizes mapped addresses and trusts only the immediate peer', () => {
  expect(parseTrustedProxyIps('127.0.0.1, ::ffff:127.0.0.1')).toEqual(['127.0.0.1']);
  const trust = trustedProxy(['127.0.0.1']);
  expect(trust('::ffff:127.0.0.1', 0)).toBe(true);
  expect(trust('127.0.0.1', 1)).toBe(false);
});
it.each([[[]], [['192.0.2.1']]])(
  'ignores spoofed forwarding headers from an untrusted peer (%j)',
  async (ips) => {
    const app = express();
    app.set('trust proxy', trustedProxy(ips));
    app.get('/', (req, res) => res.json({ ip: req.ip, protocol: req.protocol }));
    const response = await request(app)
      .get('/')
      .set('X-Forwarded-For', '203.0.113.2')
      .set('X-Forwarded-Proto', 'https');
    expect(response.body.ip).not.toBe('203.0.113.2');
    expect(response.body.protocol).toBe('http');
  },
);
it('accepts one proxy hop, keeps distinct client IPs and ignores an injected earlier hop', async () => {
  const app = express();
  app.set('trust proxy', trustedProxy(['127.0.0.1', '::1']));
  app.get('/', (req, res) => res.json({ ip: req.ip, protocol: req.protocol }));
  for (const ip of ['203.0.113.2', '203.0.113.3']) {
    const response = await request(app)
      .get('/')
      .set('X-Forwarded-For', `198.51.100.1, ${ip}`)
      .set('X-Forwarded-Proto', 'https');
    expect(response.body).toEqual({ ip, protocol: 'https' });
  }
});
