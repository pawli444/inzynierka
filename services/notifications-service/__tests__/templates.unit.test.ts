import request from 'supertest';
import type { Pool } from 'pg';
import { templateNames, previewTemplate, renderTemplate } from '../src/templates.ts';
import { createNotificationsApp } from '../src/app.ts';

it.each(templateNames)('renders %s in HTML and readable plain text', (name) => {
  const result = previewTemplate(name);
  expect(result.subject).toContain('NutriPlan');
  expect(result.html).toContain('<!doctype html>');
  expect(result.html).toContain('<header>');
  expect(result.html).toContain('<footer');
  expect(result.text).toContain('Cześć, Jan!');
  expect(result.text).not.toMatch(/<\/?(?:p|a|html|strong|footer)\b/);
  expect(result.text).not.toContain('{{');
});

it('escapes HTML variables without interpreting user-supplied template syntax', () => {
  const firstName = '<script>alert(1)</script> {{subject}}';
  const result = renderTemplate('WELCOME', { firstName });
  expect(result.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; {{subject}}');
  expect(result.html).not.toContain('<script>');
  expect(result.text).toContain(firstName);
});

it('validates required variables and rejects unsafe links', () => {
  for (const actionUrl of ['javascript:alert(1)', 'data:text/html,test', '//example.com']) {
    expect(() => renderTemplate('PASSWORD_RESET', { actionUrl })).toThrow();
  }
  expect(() => renderTemplate('PASSWORD_RESET', {})).toThrow();
  expect(() => renderTemplate('WELCOME', { unexpected: 'value' })).toThrow();
  const result = renderTemplate('PASSWORD_RESET', {
    actionUrl: 'https://example.com/reset?a=1&b=2#token=test',
  });
  expect(result.html).toContain('a&#x3D;1&amp;b&#x3D;2');
  expect(result.text).toContain('https://example.com/reset?a=1&b=2#token=test');
});

it('uses grosze and distinguishes a failed attempt from cancellation', () => {
  const result = previewTemplate('PAYMENT_SUCCESS');
  expect(result.text).toMatch(/350[\s\u00a0]*[,.]00/);
  expect(previewTemplate('PAYMENT_FAILED').text).toContain('Możesz ponowić płatność');
  expect(previewTemplate('PAYMENT_FAILED').text).toContain('nie oznacza anulowania');
  expect(previewTemplate('ORDER_CONFIRMATION').text).toContain('Oczekuje ono na płatność');
});

it('protects preview, returns synthetic data only and rejects unknown template names', async () => {
  const app = createNotificationsApp({
    db: {} as Pool,
    transport: { async send() {} },
    serviceToken: 'internal-test',
    pingRedis: async () => 'PONG',
  });
  await request(app).get('/internal/notifications/preview/WELCOME').expect(403);
  for (const name of templateNames) {
    const response = await request(app)
      .get(`/internal/notifications/preview/${name}`)
      .set('X-Service-Token', 'internal-test')
      .expect(200);
    expect(response.body.data.text).toContain('Jan');
    expect(response.headers['cache-control']).toBe('no-store');
  }
  await request(app)
    .get('/internal/notifications/preview/NOT_REAL')
    .set('X-Service-Token', 'internal-test')
    .expect(404);
  await request(app)
    .post('/internal/notifications')
    .set('X-Service-Token', 'internal-test')
    .send({ to: 'test@example.com', template: 'PASSWORD_RESET', data: {} })
    .expect(400);
});
