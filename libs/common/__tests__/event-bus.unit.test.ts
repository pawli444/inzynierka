import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { EventBus } from '../src/event-bus.ts';

describe('EventBus', () => {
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
