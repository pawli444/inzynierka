import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';

await import('./erd.ts');
await import('./events.ts');

const directory = new URL('../../docs/diagrams/', import.meta.url);
const read = (path: string) => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const reviews: Record<string, string[]> = {
  'c4-context.mmd': [
    'frontend/src/App.tsx',
    'services/recommendations-service/src/ai/routes.ts',
    'services/notifications-service/src/mail.ts',
    'services/delivery-service/src/ors-config.ts',
    'services/payments-service/src/config.ts',
  ],
  'c4-containers.mmd': [
    'docker-compose.yml',
    'docker-compose.prod.yml',
    'docker-compose.tls.yml',
    'docker/nginx/frontend.conf',
    'docker/nginx/nginx.conf.template',
    'services/api-gateway/src/app.ts',
  ],
  'c4-recommendations.mmd': [
    'services/recommendations-service/src/app.ts',
    'services/recommendations-service/src/server.ts',
    'services/recommendations-service/src/plans/generate.ts',
    'services/recommendations-service/src/plans/repository.ts',
    'services/recommendations-service/src/plans/renewals.ts',
    'services/recommendations-service/src/plans/lifecycle.ts',
    'services/recommendations-service/src/plans/explanation.ts',
    'services/recommendations-service/src/ai/routes.ts',
    'services/recommendations-service/src/benchmark/routes.ts',
    'services/recommendations-service/src/benchmark/jobs.ts',
  ],
  'plan-generation.mmd': [
    'services/recommendations-service/src/config/generation-policy.ts',
    'services/recommendations-service/src/plans/generate.ts',
    'services/recommendations-service/src/plans/diagnostics.ts',
    'services/recommendations-service/src/plans/pool-cache.ts',
    'services/recommendations-service/src/plans/generation-queue.ts',
    'services/recommendations-service/src/filtering/content-based.ts',
    'services/recommendations-service/src/optimizers/strategy.ts',
    'services/recommendations-service/src/evaluation/evaluate-plan.ts',
    'services/recommendations-service/src/plans/repository.ts',
  ],
  'order-saga.mmd': [
    'libs/contracts/src/orders.ts',
    'services/orders-service/src/checkout.ts',
    'services/orders-service/src/saga.ts',
    'services/orders-service/src/states.ts',
    'services/payments-service/src/app.ts',
    'services/payments-service/src/checkout.ts',
    'services/payments-service/src/mock-provider.ts',
    'services/payments-service/src/webhook.ts',
    'services/payments-service/src/refunds.ts',
    'services/payments-service/src/close-checkout.ts',
    'services/payments-service/src/cancellation-compensation.ts',
    'services/orders-service/src/cancellations.ts',
    'services/delivery-service/src/orders.ts',
    'services/delivery-service/src/routes-api.ts',
    'services/delivery-service/src/tracking.ts',
    'services/delivery-service/src/route-planning.ts',
  ],
  'event-flow.mmd': [
    'libs/contracts/src/events.ts',
    'libs/common/src/outbox.ts',
    'libs/common/src/stream-consumer.ts',
    'services/notifications-service/src/event-jobs.ts',
    'services/notifications-service/src/preferences.ts',
    'services/notifications-service/src/queue.ts',
    'services/notifications-service/src/delivery-policy.ts',
    'services/notifications-service/src/consumer.ts',
    'services/delivery-service/src/consumer.ts',
    'services/delivery-service/src/reminders.ts',
    'services/orders-service/src/saga-consumer.ts',
    'services/recommendations-service/src/plans/cache-invalidation.ts',
    'services/recommendations-service/src/plans/order-projection.ts',
  ],
};
const sourcePaths = [...new Set(Object.values(reviews).flat())].sort();
const sourceHashes = Object.fromEntries(
  await Promise.all(sourcePaths.map(async (path) => [path, sha(await read(path))])),
);
const diagramHashes = Object.fromEntries(
  await Promise.all(
    Object.keys(reviews)
      .sort()
      .map(async (file) => [file, sha(await readFile(new URL(file, directory), 'utf8'))]),
  ),
);
const auditPath = new URL('source-review.json', directory);
if (process.argv.includes('--record-review')) {
  // This records a completed source review. It cannot establish semantic correctness itself.
  await writeFile(
    auditPath,
    JSON.stringify(
      {
        reviewedOn: new Date().toISOString().slice(0, 10),
        scope:
          'Source review of six architecture/process diagrams; ERD/event catalogs checked separately',
        limitation:
          'Hash checks detect drift; they do not replace reading and reviewing changed code',
        reviews,
        sourceHashes,
        diagramHashes,
      },
      null,
      2,
    ) + '\n',
  );
}
const audit = JSON.parse(await readFile(auditPath, 'utf8'));
assert.deepEqual(audit.reviews, reviews);
assert.deepEqual(
  audit.sourceHashes,
  sourceHashes,
  'Architecture sources changed; review diagrams before recording again',
);
assert.deepEqual(audit.diagramHashes, diagramHashes, 'Diagram changed since its source review');

const report = JSON.parse(await readFile(new URL('render-report.json', directory), 'utf8')) as {
  mermaidVersion: string;
  mermaidBundleSha256: string;
  rendererSha256: string;
  diagrams: Array<{
    source: string;
    svg: string;
    sourceSha256: string;
    svgSha256: string;
    width: number;
    height: number;
  }>;
};
assert.equal(report.mermaidVersion, '11.12.0');
assert.equal(
  report.rendererSha256,
  sha(await read('scripts/diagrams/render.ts')),
  'Renderer changed; regenerate SVGs',
);
assert.equal(
  report.mermaidBundleSha256,
  '07e37dfa97b337ccc85365d57eddf99b9706f09db3b59b260d0333b23b343c4b',
);
const sources = (await readdir(directory)).filter((file) => file.endsWith('.mmd')).sort();
assert.equal(sources.length, 13);
assert.deepEqual(report.diagrams.map((diagram) => diagram.source).sort(), sources);
for (const item of report.diagrams) {
  assert.equal(item.svg, item.source.replace(/\.mmd$/, '.svg'));
  assert.equal(
    sha(await readFile(new URL(item.source, directory), 'utf8')),
    item.sourceSha256,
    `Stale render: ${item.source}`,
  );
  const svg = await readFile(new URL(item.svg, directory), 'utf8');
  assert.equal(sha(svg), item.svgSha256, `Modified SVG: ${item.svg}`);
  assert.match(svg, /^<svg\b/);
  assert.ok(svg.trimEnd().endsWith('</svg>'));
  assert.doesNotMatch(svg, /<script\b|<foreignObject\b|<image\b/);
  assert.ok(item.width > 100 && item.height > 50);
}
console.log(
  `I-134: ${sources.length} source/SVG pairs and ${sourcePaths.length} reviewed source hashes verified.`,
);
