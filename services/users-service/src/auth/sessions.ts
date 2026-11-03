import { UnauthorizedError } from '@nutriplan/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '../generated/prisma/client.ts';

export const hashRefreshToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');
const lockUser = async (tx: Prisma.TransactionClient, userId: string) => {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
};

export async function createSession(
  db: PrismaClient,
  userId: string,
  days: number,
  metadata: { userAgent?: string; ipAddress?: string },
  expectedPasswordHash?: string,
) {
  const token = randomBytes(32).toString('hex');
  const familyId = randomUUID();
  await db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const account = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (
      !account.isActive ||
      (account.lockedUntil && account.lockedUntil > new Date()) ||
      (expectedPasswordHash && account.passwordHash !== expectedPasswordHash)
    )
      throw new UnauthorizedError('Invalid email or password');
    const now = new Date();
    const sessions = await tx.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const activeFamilies = [...new Set(sessions.map((session) => session.familyId))];
    const familiesByAge = await tx.refreshToken.groupBy({
      by: ['familyId'],
      where: { userId, familyId: { in: activeFamilies } },
      _min: { createdAt: true },
      orderBy: [{ _min: { createdAt: 'desc' } }, { familyId: 'desc' }],
    });
    const families = familiesByAge.map((family) => family.familyId);
    await tx.refreshToken.updateMany({
      where: { userId, familyId: { in: families.slice(4) }, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: hashRefreshToken(token),
        expiresAt: new Date(now.getTime() + days * 86400000),
        ...metadata,
      },
    });
  });
  return { token, familyId };
}

export async function rotateSession(
  db: PrismaClient,
  tokenHash: string,
  days: number,
  metadata: { userAgent?: string; ipAddress?: string },
  validateCsrf: (familyId: string) => void,
) {
  const initial = await db.refreshToken.findUnique({ where: { tokenHash } });
  if (!initial) return { status: 'invalid' } as const;
  validateCsrf(initial.familyId);
  return db.$transaction(async (tx) => {
    // Every family mutation locks the user, including login's session cap and logout.
    await lockUser(tx, initial.userId);
    const session = await tx.refreshToken.findUnique({ where: { tokenHash } });
    if (!session) return { status: 'invalid' } as const;
    const now = new Date();
    if (session.revokedAt) {
      await tx.refreshToken.updateMany({
        where: { userId: session.userId, familyId: session.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      // Return instead of throwing: revocation must COMMIT before HTTP 401.
      return { status: 'reuse', userId: session.userId, familyId: session.familyId } as const;
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id: session.userId } });
    if (session.expiresAt <= now || !user.isActive) return { status: 'invalid' } as const;
    const token = randomBytes(32).toString('hex');
    await tx.refreshToken.update({ where: { id: session.id }, data: { revokedAt: now } });
    await tx.refreshToken.create({
      data: {
        userId: user.id,
        familyId: session.familyId,
        tokenHash: hashRefreshToken(token),
        expiresAt: new Date(now.getTime() + days * 86400000),
        ...metadata,
      },
    });
    return {
      status: 'ok',
      token,
      familyId: session.familyId,
      userId: user.id,
      role: user.role,
    } as const;
  });
}

export async function revokeSession(
  db: PrismaClient,
  tokenHash: string,
  validateCsrf: (familyId: string) => void,
): Promise<void> {
  const session = await db.refreshToken.findUnique({ where: { tokenHash } });
  if (!session) return;
  validateCsrf(session.familyId);
  await db.$transaction(async (tx) => {
    await lockUser(tx, session.userId);
    await tx.refreshToken.updateMany({
      where: { userId: session.userId, familyId: session.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
}

export async function cleanupExpiredSessions(db: PrismaClient): Promise<number> {
  // Keep expired ancestors while a successor is unexpired, so reuse remains detectable.
  return db.$executeRaw`DELETE FROM "RefreshToken" expired
    WHERE expired."expiresAt" <= CURRENT_TIMESTAMP
    AND NOT EXISTS (SELECT 1 FROM "RefreshToken" successor
      WHERE successor."familyId" = expired."familyId"
      AND successor."expiresAt" > CURRENT_TIMESTAMP)`;
}
