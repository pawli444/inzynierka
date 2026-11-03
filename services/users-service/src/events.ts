import { randomUUID } from 'node:crypto';
import type { Prisma } from './generated/prisma/client.ts';
export async function appendUserEvent(
  tx: Prisma.TransactionClient,
  userId: string,
  type: string,
  payload: Prisma.InputJsonObject,
  correlationId: string,
) {
  const user = await tx.user.update({
    where: { id: userId },
    data: { eventSequence: { increment: 1 } },
    select: { eventSequence: true },
  });
  const eventId = randomUUID();
  await tx.outboxEvent.create({
    data: {
      id: eventId,
      aggregateId: userId,
      sequence: user.eventSequence,
      type,
      payload: {
        eventId,
        type,
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId,
        producer: 'users-service',
        payload,
      },
    },
  });
}
export async function lockUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
}
