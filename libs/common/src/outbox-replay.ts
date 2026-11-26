import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
import type { OutboxDatabase } from './outbox.ts';
import { EventBus } from './event-bus.ts';
import { ConflictError, ValidationError } from './errors.ts';

export interface ReplaySource {
  name: string;
  db: OutboxDatabase;
}
type Row = {
  id: string;
  type: string;
  payload: unknown;
  aggregateId: string;
  sequence: number;
  status: string;
};
export const replayGroups = [
  ...['order.confirmed', 'order.cancelled', 'order.status.changed'].map((type) => ({
    stream: `events:${type}`,
    group: 'delivery-orders-v1',
  })),
  ...[
    'payment.succeeded',
    'payment.failed',
    'payment.expired',
    'payment.refunded',
    'delivery.completed',
  ].map((type) => ({ stream: `events:${type}`, group: 'orders-saga-v1' })),
  { stream: 'events:order.created', group: 'recommendations-orders-v1' },
  { stream: 'events:order.cancelled', group: 'payments-compensation-v1' },
  { stream: 'events:user.profile.updated', group: 'recommendations-cache-v1' },
  { stream: 'events:menu.updated', group: 'recommendations-cache-v1' },
  ...[
    'user.password.reset.requested',
    'user.password.changed',
    'user.account.locked',
    'user.registered',
    'order.created',
    'payment.succeeded',
    'payment.failed',
    'payment.expired',
    'payment.refunded',
    'order.cancelled',
    'subscription.renewal.reminder',
    'delivery.scheduled',
    'delivery.reminder',
    'delivery.completed',
    'mealplan.generated',
  ].map((type) => ({ stream: `events:${type}`, group: 'notifications-email' })),
];
const markerKey = 'recovery:outbox-replay';

export async function inspectReplayWindow(sources: ReplaySource[], at = new Date()) {
  if (!sources.length || new Set(sources.map((source) => source.name)).size !== sources.length)
    throw new ValidationError('Wymagane unikalne źródła replay');
  const cutoff = new Date(at.getTime() - 30 * 86400000);
  return Promise.all(
    sources.map(async (source) => {
      const rows = await source.db.$queryRaw<Row[]>`
      SELECT id, type, payload, "aggregateId", sequence, status FROM "OutboxEvent"
      WHERE status <> 'PUBLISHED' OR "publishedAt" >= ${cutoff}
      ORDER BY "aggregateId", sequence, id LIMIT 50001`;
      if (rows.length > 50000)
        throw new ValidationError(
          `Za duże okno replay w ${source.name}; wymagane uzgodnienie procedury dla większego wolumenu`,
        );
      for (const row of rows) {
        const envelope = eventEnvelopeSchema.safeParse(row.payload);
        if (
          !Number.isInteger(row.sequence) ||
          row.sequence < 1 ||
          !['PENDING', 'PUBLISHED', 'DEAD'].includes(row.status) ||
          !envelope.success ||
          envelope.data.eventId !== row.id ||
          envelope.data.type !== row.type
        )
          throw new ValidationError(
            `Niespójna koperta outboxu w ${source.name}, eventId=${row.id}`,
          );
      }
      return { source, rows };
    }),
  );
}

/** Does not delete Redis data. The caller verifies both producer and consumer pause. */
export async function replayOutboxes({
  sources,
  redis,
  publishersPaused,
  consumersPaused,
  resume = false,
  groups = replayGroups,
  now = new Date(),
}: {
  sources: ReplaySource[];
  redis: Redis;
  publishersPaused: boolean;
  consumersPaused: boolean;
  resume?: boolean;
  groups?: { stream: string; group: string }[];
  now?: Date;
}) {
  if (!publishersPaused || !consumersPaused)
    throw new ValidationError('Replay wymaga pauzy publikacji i odbiorców');
  const existing = await redis.get(markerKey);
  let marker: {
    runId: string;
    state: string;
    startedAt: string;
    sources: string[];
    counts?: Record<string, number>;
  };
  if (resume) {
    if (!existing) throw new ConflictError('Brak rozpoczętego replay do wznowienia');
    marker = JSON.parse(existing);
    if (
      !['running', 'complete'].includes(marker.state) ||
      JSON.stringify(marker.sources) !== JSON.stringify(sources.map((source) => source.name)) ||
      now.getTime() - Date.parse(marker.startedAt) > 86400000
    )
      throw new ConflictError('Nie można wznowić tego replay; wymagane uzgodnienie stanu');
    if (marker.state === 'complete') {
      const counts = marker.counts;
      if (
        !counts ||
        sources.some(({ name }) => !Number.isInteger(counts[name]) || counts[name] < 0)
      )
        throw new ConflictError('Nieprawidłowe podsumowanie zakończonego replay');
      return { runId: marker.runId, counts };
    }
  } else {
    if (existing)
      throw new ConflictError(
        'Broker ma już znacznik odzyskiwania; nie uruchamiamy nowej odbudowy',
      );
    let cursor = '0';
    do {
      const result = await redis.scan(cursor, 'MATCH', 'events:*', 'COUNT', 200);
      cursor = result[0];
      for (const stream of result[1])
        if (await redis.xlen(stream))
          throw new ConflictError(
            'Broker zawiera już zdarzenia; pełny replay wymaga pustych strumieni po utracie danych',
          );
    } while (cursor !== '0');
    marker = {
      runId: randomUUID(),
      state: 'running',
      startedAt: now.toISOString(),
      sources: sources.map((source) => source.name),
    };
  }
  // Validate the entire retained window before changing broker data or outbox states.
  const plan = await inspectReplayWindow(sources, new Date(marker.startedAt));
  if (!resume && !(await redis.set(markerKey, JSON.stringify(marker), 'NX')))
    throw new ConflictError('Inny replay został już rozpoczęty');
  for (const { stream, group } of groups) {
    try {
      await redis.xgroup('CREATE', stream, group, '0-0', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      await redis.xgroup('SETID', stream, group, '0-0');
    }
  }
  const bus = new EventBus({ publisher: redis });
  const counts: Record<string, number> = {};
  for (const { source, rows } of plan) {
    counts[source.name] = 0;
    for (const row of rows) {
      await bus.publishStored(row.payload);
      await source.db
        .$executeRaw`UPDATE "OutboxEvent" SET status = 'PUBLISHED', "publishedAt" = COALESCE("publishedAt", ${now}), "nextAttemptAt" = NULL, "lastError" = NULL WHERE id = ${row.id}`;
      counts[source.name]++;
    }
  }
  await redis.set(markerKey, JSON.stringify({ ...marker, state: 'complete', counts }));
  return { runId: marker.runId, counts };
}
