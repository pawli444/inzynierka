/** Test-only observer loaded before application entrypoints through NODE_OPTIONS. */
import { channel } from 'node:diagnostics_channel';
import { writeFileSync } from 'node:fs';
import { threadId, isMainThread } from 'node:worker_threads';

const file = `/tmp/nutriplan-network-${process.pid}-${threadId}.json`;
const counts = {
  instrumented: true,
  application: process.argv.some((arg) => /services\/[^/]+\/src\/(index|server)\.ts$/.test(arg)),
  externalAttempts: 0,
  mockAttempts: 0,
};
const internal = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  'api-gateway',
  'users-service',
  'menu-service',
  'recommendations-service',
  'orders-service',
  'payments-service',
  'notifications-service',
  'delivery-service',
]);
const save = () => writeFileSync(file, JSON.stringify(counts));
if (isMainThread) save();
function observe(hostname: string) {
  if (internal.has(hostname)) return;
  if (hostname === 'api.stripe.com') counts.mockAttempts++;
  else counts.externalAttempts++;
  save();
}
channel('undici:request:create').subscribe((message) => {
  const request = (message as { request: { origin: string } }).request;
  observe(new URL(String(request.origin)).hostname);
});
channel('http.client.request.start').subscribe((message) => {
  const request = (message as { request: { host: string } }).request;
  observe(new URL('http://' + request.host).hostname);
});
