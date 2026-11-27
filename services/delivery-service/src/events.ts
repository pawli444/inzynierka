import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { eventEnvelopeSchema } from '@nutriplan/contracts';
export async function appendDeliveryEvent(
  tx: PoolClient,
  id: string,
  type: 'delivery.scheduled' | 'delivery.completed' | 'delivery.reminder',
  extra: Record<string, unknown>,
  correlationId: string,
  now: Date,
) {
  const delivery = (
    await tx.query(
      'UPDATE "Delivery" SET "eventSequence"="eventSequence"+1 WHERE id=$1 RETURNING "eventSequence","orderId","userId","deliveryDate"::text AS date,"scheduledDate"::text AS "scheduledDate"',
      [id],
    )
  ).rows[0];
  if (!delivery) throw new Error('Delivery missing');
  const eventId = randomUUID(),
    envelope = eventEnvelopeSchema.parse({
      eventId,
      type,
      version: 1,
      producer: 'delivery-service',
      occurredAt: now.toISOString(),
      correlationId,
      payload: {
        deliveryId: id,
        orderId: delivery.orderId,
        userId: delivery.userId,
        deliveryDate: type === 'delivery.completed' ? delivery.date : delivery.scheduledDate,
        ...(type === 'delivery.completed' && delivery.scheduledDate !== delivery.date
          ? { scheduledDate: delivery.scheduledDate }
          : {}),
        ...extra,
      },
    });
  await tx.query(
    'INSERT INTO "OutboxEvent" (id,type,payload,"aggregateId",sequence) VALUES ($1,$2,$3,$4,$5)',
    [eventId, type, JSON.stringify(envelope), id, delivery.eventSequence],
  );
}
