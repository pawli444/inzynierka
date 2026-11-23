/** Test-only observer loaded before application entrypoints through NODE_OPTIONS. */
import { channel } from 'node:diagnostics_channel';
import { writeFileSync, appendFileSync } from 'node:fs';
import { threadId, isMainThread } from 'node:worker_threads';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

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

// Opt-in measurement only. Keep five-second windows so setup can be excluded later.
if (process.env.NUTRIPLAN_PERF_TRACE === '1' && counts.application && isMainThread) {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  let start = Date.now(),
    previous = performance.eventLoopUtilization();
  const loopFile = `/tmp/nutriplan-loop-${process.pid}.jsonl`;
  const kind = /services\/[^/]+\/src\/(index|server)\.ts$/.test(process.argv[1] ?? '')
    ? 'application'
    : 'launcher';
  const timer = setInterval(() => {
    const end = Date.now(),
      current = performance.eventLoopUtilization();
    const delta = performance.eventLoopUtilization(current, previous);
    appendFileSync(
      loopFile,
      JSON.stringify({
        start,
        end,
        pid: process.pid,
        kind,
        p50Ms: histogram.percentile(50) / 1e6,
        p95Ms: histogram.percentile(95) / 1e6,
        p99Ms: histogram.percentile(99) / 1e6,
        maxMs: histogram.max / 1e6,
        utilization: delta.utilization,
      }) + '\n',
    );
    histogram.reset();
    previous = current;
    start = end;
  }, 5000);
  timer.unref();
}
