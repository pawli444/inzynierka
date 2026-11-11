import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { EventBus } from '../src/event-bus.ts';

describe('EventBus', () => {
  it('publishes the stored envelope to Streams without changing identity on retry', async () => {
    const publisher = { xadd: jest.fn(async () => '123-0') };
    const bus = new EventBus({ publisher });
    const event = {
      eventId: '00000000-0000-4000-8000-000000000001',
      type: 'order.status.changed',
      version: 1,
      occurredAt: '2026-11-11T12:00:00.000Z',
      correlationId: '00000000-0000-4000-8000-000000000002',
      producer: 'orders-service',
      payload: { orderId: 'same-order' },
    };
    await bus.publishStored(event);
    await bus.publishStored(event);
    expect(publisher.xadd).toHaveBeenCalledTimes(2);
    expect(publisher.xadd).toHaveBeenNthCalledWith(
      1,
      'events:order.status.changed',
      '*',
      'event',
      JSON.stringify(event),
    );
    expect(publisher.xadd.mock.calls[1]).toEqual(publisher.xadd.mock.calls[0]);
  });

  it('requires a Streams acknowledgement before reporting stored publication success', async () => {
    const bus = new EventBus({ publisher: { xadd: jest.fn(async () => null) } });
    await expect(
      bus.publishStored({
        eventId: '00000000-0000-4000-8000-000000000001',
        type: 'menu.updated',
        version: 1,
        occurredAt: '2026-11-11T12:00:00.000Z',
        correlationId: '00000000-0000-4000-8000-000000000002',
        producer: 'menu-service',
        payload: {},
      }),
    ).rejects.toThrow('acknowledgement');
  });
  it('publishes the versioned event envelope', async () => {
    const publisher = {
      publish: jest.fn(async () => 1),
      duplicate: () => new EventEmitter(),
    };
    const bus = new EventBus({ publisher, producer: 'users-service' });

    const event = await bus.publish(
      'user.registered',
      { userId: '00000000-0000-4000-8000-000000000001', email: 'a@example.com', firstName: 'Ada' },
      { correlationId: '00000000-0000-4000-8000-000000000002' },
    );

    expect(event).toMatchObject({
      type: 'user.registered',
      version: 1,
      producer: 'users-service',
    });
    expect(publisher.publish).toHaveBeenCalledWith('events:user.registered', JSON.stringify(event));
  });

  it('rejects event types outside the shared contract', async () => {
    const bus = new EventBus({ publisher: { publish: jest.fn() } });
    await expect(bus.publish('made.up', {})).rejects.toThrow();
  });
});
