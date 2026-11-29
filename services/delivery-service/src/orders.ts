import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { eventEnvelopeSchema, orderMealSlots, orderStatusSchema } from '@nutriplan/contracts';
export const windowSchema = z
  .object({
    timeWindowZone: z.enum(['UTC', 'Europe/Warsaw']).default('UTC'),
    timeWindowFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timeWindowTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  })
  .strict()
  .refine((value) => value.timeWindowFrom < value.timeWindowTo, 'Window must end after start');
const snapshotSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  status: orderStatusSchema,
  startDate: z.iso.datetime(),
  endDate: z.iso.datetime(),
  addressSnapshot: z
    .object({
      street: z.string().min(1),
      city: z.string().min(1),
      postalCode: z.string().regex(/^\d{2}-\d{3}$/),
    })
    .passthrough(),
  items: z
    .array(z.object({ slot: z.enum(orderMealSlots), deliveryDate: z.iso.datetime() }))
    .length(35),
});
export interface DeliveryConfig {
  ordersUrl: string;
  serviceToken: string;
  fetchImpl?: typeof fetch;
}
export async function applyOrderEvent(
  raw: string,
  db: Pool,
  config: DeliveryConfig,
  now = new Date(),
) {
  const event = eventEnvelopeSchema.parse(JSON.parse(raw));
  if (
    event.version !== 1 ||
    event.producer !== 'orders-service' ||
    !['order.confirmed', 'order.cancelled', 'order.status.changed'].includes(event.type)
  )
    throw new Error('Invalid delivery order event');
  if (event.type === 'order.status.changed' && event.payload.to !== 'REFUNDED') return;
  const payload = z
    .object({
      orderId: z.uuid(),
      userId: z.uuid(),
      deliveryDates: z.array(z.iso.date()).length(7).optional(),
    })
    .parse(event.payload);
  if (
    (await db.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.eventId])).rowCount
  )
    return;
  const response = await (config.fetchImpl ?? fetch)(
    new URL(`/internal/orders/${payload.orderId}`, config.ordersUrl),
    { headers: { 'X-Service-Token': config.serviceToken }, signal: AbortSignal.timeout(4000) },
  );
  if (!response.ok) throw new Error('Order snapshot unavailable');
  const order = snapshotSchema.parse((await response.json()).data);
  if (order.id !== payload.orderId || order.userId !== payload.userId)
    throw new Error('Order identity mismatch');
  const dates = [...new Set(order.items.map((item) => item.deliveryDate.slice(0, 10)))].sort();
  if (
    dates.length !== 7 ||
    dates[0] !== order.startDate.slice(0, 10) ||
    dates[6] !== order.endDate.slice(0, 10)
  )
    throw new Error('Invalid delivery week');
  for (let i = 0; i < dates.length; i++) {
    const items = order.items.filter((item) => item.deliveryDate.slice(0, 10) === dates[i]);
    if (
      Date.parse(dates[i]) !== Date.parse(dates[0]) + i * 86400000 ||
      items.length !== 5 ||
      new Set(items.map((item) => item.slot)).size !== 5
    )
      throw new Error('Invalid delivery slots');
  }
  if (
    event.type === 'order.confirmed' &&
    (!payload.deliveryDates ||
      JSON.stringify([...payload.deliveryDates].sort()) !== JSON.stringify(dates))
  )
    throw new Error('Delivery dates mismatch');
  if (event.type === 'order.cancelled' && !['CANCELLED', 'REFUNDED'].includes(order.status))
    throw new Error('Cancellation is not confirmed');
  if (event.type === 'order.status.changed' && order.status !== 'REFUNDED')
    throw new Error('Refund is not confirmed');
  if (
    event.type === 'order.confirmed' &&
    ![
      'CONFIRMED',
      'IN_PREPARATION',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'REFUNDED',
    ].includes(order.status)
  )
    throw new Error('Order is not confirmed');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [payload.orderId]);
    if (
      (await client.query('SELECT 1 FROM "ProcessedEvent" WHERE "eventId"=$1', [event.eventId]))
        .rowCount
    ) {
      await client.query('COMMIT');
      return;
    }
    const cancelled = ['CANCELLED', 'REFUNDED'].includes(order.status);
    await client.query(
      'INSERT INTO "DeliveryOrder" ("orderId","userId","status") VALUES ($1,$2,$3) ON CONFLICT ("orderId") DO UPDATE SET "status"=CASE WHEN "DeliveryOrder"."status"=\'CANCELLED\' THEN \'CANCELLED\' ELSE EXCLUDED."status" END',
      [payload.orderId, payload.userId, cancelled ? 'CANCELLED' : 'CONFIRMED'],
    );
    const projection = (
      await client.query('SELECT "status","userId" FROM "DeliveryOrder" WHERE "orderId"=$1', [
        payload.orderId,
      ])
    ).rows[0];
    if (projection.userId !== payload.userId) throw new Error('Delivery owner changed');
    const state = projection.status;
    if (state === 'CANCELLED')
      await client.query(
        'UPDATE "Delivery" SET "status"=\'CANCELLED\' WHERE "orderId"=$1 AND "status"<>\'DELIVERED\' AND "scheduledDate">=$2::date',
        [payload.orderId, now.toISOString().slice(0, 10)],
      );
    else {
      const pref = (
        await client.query(
          'SELECT "timeWindowFrom","timeWindowTo","timeWindowZone" FROM "DeliveryPreference" WHERE "userId"=$1',
          [payload.userId],
        )
      ).rows[0] ?? { timeWindowFrom: '06:00', timeWindowTo: '10:00', timeWindowZone: 'UTC' };
      for (const date of dates)
        await client.query(
          'INSERT INTO "Delivery" ("id","orderId","userId","deliveryDate","address","timeWindowFrom","timeWindowTo","timeWindowZone") VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT ("orderId","deliveryDate") DO NOTHING',
          [
            randomUUID(),
            payload.orderId,
            payload.userId,
            date,
            JSON.stringify(order.addressSnapshot),
            pref.timeWindowFrom,
            pref.timeWindowTo,
            pref.timeWindowZone,
          ],
        );
    }
    await client.query('INSERT INTO "ProcessedEvent" ("eventId") VALUES ($1)', [event.eventId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
