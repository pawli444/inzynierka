import { eventEnvelopeSchema, type EventEnvelope } from '@nutriplan/contracts';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { logger as defaultLogger } from './logger.ts';

type EventHandler = (event: EventEnvelope) => void | Promise<void>;

interface EventBusOptions {
  publisher: Redis;
  producer?: string;
  logger?: Pick<Logger, 'error' | 'warn'>;
}

const channelFor = (type: string) => `events:${type}`;

export class EventBus {
  private readonly publisher: Redis;
  private readonly producer: string;
  private readonly logger: Pick<Logger, 'error' | 'warn'>;
  private subscriber: Redis | null = null;
  private readonly handlers = new Map<string, Set<EventHandler>>();

  constructor({ publisher, producer, logger = defaultLogger }: EventBusOptions) {
    if (!publisher) throw new TypeError('EventBus needs a Redis publisher');
    this.publisher = publisher;
    this.producer = producer ?? process.env.SERVICE_NAME ?? 'unknown-service';
    this.logger = logger;
  }

  async publish(
    type: string,
    payload: Record<string, unknown>,
    {
      correlationId = randomUUID(),
      version = 1,
    }: { correlationId?: string; version?: number } = {},
  ): Promise<EventEnvelope> {
    const event = {
      eventId: randomUUID(),
      type,
      version,
      occurredAt: new Date().toISOString(),
      correlationId,
      producer: this.producer,
      payload,
    };
    const parsed = eventEnvelopeSchema.parse(event);
    await this.publisher.publish(channelFor(type), JSON.stringify(parsed));
    return parsed;
  }

  /** Durable outbox publication. Reuses the saved identity, version and timestamp. */
  async publishStored(raw: unknown): Promise<string> {
    const event = eventEnvelopeSchema.parse(raw);
    const streamId = await this.publisher.xadd(
      channelFor(event.type),
      '*',
      'event',
      JSON.stringify(event),
    );
    if (!streamId || !/^\d+-\d+$/.test(streamId))
      throw new Error('Missing Redis Streams acknowledgement');
    return streamId;
  }

  async subscribe(type: string, handler: EventHandler): Promise<() => Promise<void>> {
    if (typeof handler !== 'function') throw new TypeError('Event handler must be a function');
    if (!this.subscriber) {
      const subscriber = this.publisher.duplicate();
      this.subscriber = subscriber;
      subscriber.on('message', (channel, raw) => this.#handleMessage(channel, raw));
      subscriber.on('error', (error) =>
        this.logger.error({ err: error }, 'Redis subscriber error'),
      );
    }

    const handlers = this.handlers.get(type) ?? new Set();
    handlers.add(handler);
    this.handlers.set(type, handlers);
    await this.subscriber?.subscribe(channelFor(type));
    return () => this.unsubscribe(type, handler);
  }

  async unsubscribe(type: string, handler: EventHandler): Promise<void> {
    const handlers = this.handlers.get(type);
    if (!handlers) return;
    handlers.delete(handler);
    if (handlers.size > 0) return;
    this.handlers.delete(type);
    await this.subscriber?.unsubscribe(channelFor(type));
  }

  async close(): Promise<void> {
    if (this.subscriber && this.subscriber.status !== 'end') await this.subscriber.quit();
    this.handlers.clear();
  }

  async #handleMessage(channel: string, raw: string): Promise<void> {
    const type = channel.slice('events:'.length);
    const handlers = this.handlers.get(type);
    if (!handlers) return;

    let event: EventEnvelope;
    try {
      event = eventEnvelopeSchema.parse(JSON.parse(raw));
    } catch (error) {
      this.logger.warn({ err: error, type }, 'Ignoring invalid event envelope');
      return;
    }

    for (const handler of handlers) {
      try {
        await handler(event);
      } catch (error) {
        this.logger.error({ err: error, eventId: event.eventId, type }, 'Event handler failed');
      }
    }
  }
}
