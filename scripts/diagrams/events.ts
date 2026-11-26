import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import { eventTypes } from '@nutriplan/contracts';
import { sagaEventTypes } from '../../services/orders-service/src/saga.ts';
import { SAGA_GROUP } from '../../services/orders-service/src/saga-consumer.ts';
import { deliveryGroup, deliveryStreams } from '../../services/delivery-service/src/consumer.ts';
import { notificationEventTypes } from '../../services/notifications-service/src/event-jobs.ts';
import {
  compensationGroup,
  compensationStream,
} from '../../services/payments-service/src/cancellation-compensation.ts';

const sourceFiles = [
  'scripts/diagrams/events.ts',
  'libs/contracts/src/events.ts',
  'libs/common/src/event-bus.ts',
  'libs/common/src/outbox.ts',
  'libs/common/src/stream-consumer.ts',
  'services/orders-service/src/saga.ts',
  'services/orders-service/src/saga-consumer.ts',
  'services/payments-service/src/cancellation-compensation.ts',
  'services/delivery-service/src/consumer.ts',
  'services/delivery-service/src/events.ts',
  'services/notifications-service/src/event-jobs.ts',
  'services/notifications-service/src/consumer.ts',
  'services/recommendations-service/src/plans/order-projection.ts',
  'services/recommendations-service/src/plans/cache-invalidation.ts',
];
const source = async (file: string) => readFile(new URL('../../' + file, import.meta.url), 'utf8');
const invalidation = await source(
  'services/recommendations-service/src/plans/cache-invalidation.ts',
);
const cacheStreams = [
  ...(invalidation.match(/const STREAMS = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'events:([^']+)'/g),
].map((match) => match[1]);
const cacheGroup = invalidation.match(/const GROUP = '([^']+)'/)?.[1];
const projection = await source('services/recommendations-service/src/plans/order-projection.ts');
const projectionGroup = projection.match(/const group = '([^']+)'/)?.[1];
const projectionEvent = projection.match(/const stream = 'events:([^']+)'/)?.[1];
assert.equal(cacheStreams.length, 2);
assert.ok(cacheGroup && projectionGroup && projectionEvent);
const notification = await source('services/notifications-service/src/consumer.ts');
const notificationGroup = notification.match(/group: '([^']+)'/)?.[1];
assert.ok(notificationGroup);
const groups = [
  {
    name: compensationGroup,
    service: 'payments-service',
    events: [compensationStream.replace(/^events:/, '')],
    mode: 'SQL transaction: cancellation compensation job + ProcessedEvent before XACK',
  },
  {
    name: SAGA_GROUP,
    service: 'orders-service',
    events: [...sagaEventTypes] as string[],
    mode: 'SQL transaction: business effect + ProcessedEvent before XACK',
  },
  {
    name: deliveryGroup,
    service: 'delivery-service',
    events: deliveryStreams.map((stream) => stream.replace(/^events:/, '')),
    mode: 'SQL transaction: projection + ProcessedEvent before XACK',
  },
  {
    name: notificationGroup,
    service: 'notifications-service',
    events: notificationEventTypes,
    mode: 'SQL transaction: durable notification job + ProcessedEvent before XACK; physical sending is a separate worker',
  },
  {
    name: projectionGroup,
    service: 'recommendations-service',
    events: [projectionEvent],
    mode: 'SQL transaction: ORDERED projection + ProcessedEvent before XACK',
  },
  {
    name: cacheGroup,
    service: 'recommendations-service',
    events: cacheStreams,
    mode: 'Idempotent Redis cache deletion before XACK; REST version checks remain authoritative',
  },
];
const producers: Record<string, string> = {
  user: 'users-service',
  menu: 'menu-service',
  mealplan: 'recommendations-service',
  order: 'orders-service',
  subscription: 'orders-service',
  payment: 'payments-service',
  delivery: 'delivery-service',
};
for (const group of groups)
  for (const event of group.events) assert.ok((eventTypes as readonly string[]).includes(event));
const events = eventTypes.map((type) => ({
  type,
  stream: 'events:' + type,
  producer: producers[type.split('.')[0]],
  consumerGroups: groups.filter((group) => group.events.includes(type)).map((group) => group.name),
}));
assert.ok(events.every((event) => event.producer));
const value = {
  envelopeVersion: 1,
  delivery:
    'At least once within retained outbox/recovery procedure; no exactly-once SMTP guarantee',
  sourceHashes: Object.fromEntries(
    await Promise.all(
      sourceFiles.sort().map(async (file) => [
        file,
        createHash('sha256')
          .update(await source(file))
          .digest('hex'),
      ]),
    ),
  ),
  groups,
  events,
};
const output = new URL('../../docs/diagrams/event-catalog.json', import.meta.url);
const text = JSON.stringify(value, null, 2) + '\n';
if (process.argv.includes('--generate')) await writeFile(output, text);
else
  assert.equal(
    await readFile(output, 'utf8'),
    text,
    'Event sources changed; regenerate and review diagrams',
  );
console.log(
  'I-134:',
  events.length,
  'contract event types,',
  groups.length,
  'consumer groups;',
  events.filter((event) => !event.consumerGroups.length).length,
  'types without an active domain consumer.',
);
const matrix = await format(
  [
    '| Typ | Producent | Grupy konsumentów |',
    '| --- | --- | --- |',
    ...events.map(
      (event) =>
        `| ${event.type} | ${event.producer} | ${event.consumerGroups.join(', ') || 'brak'} |`,
    ),
  ].join('\n'),
  { parser: 'markdown', printWidth: 100 },
);
const readmeUrl = new URL('../../docs/diagrams/README.md', import.meta.url);
const readme = await readFile(readmeUrl, 'utf8');
const section = /<!-- event-matrix:start -->[\s\S]*?<!-- event-matrix:end -->/;
assert.match(readme, section);
const expected = `<!-- event-matrix:start -->\n\n${matrix}\n<!-- event-matrix:end -->`;
if (process.argv.includes('--generate'))
  await writeFile(readmeUrl, readme.replace(section, expected));
else assert.equal(readme.match(section)?.[0], expected, 'Event table in README is stale');
