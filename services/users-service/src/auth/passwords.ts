import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { Router } from 'express';
import { body } from 'express-validator';
import {
  authenticate,
  allowBodyFields,
  ForbiddenError,
  UnauthorizedError,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { UsersConfig } from '../config/env.ts';
import { asyncRoute, validate } from '../http.ts';
import { appendUserEvent, lockUser } from '../events.ts';
import { hashRefreshToken } from './sessions.ts';
import { encryptResetToken } from '@nutriplan/common';
import { isAcceptablePassword, noLimit, type LoginProtection } from './protection.ts';

export function createPasswordRouter(
  db: PrismaClient,
  config: UsersConfig,
  protection?: LoginProtection,
) {
  const router = Router();
  router.use((req, _res, next) => {
    const origin = req.get('Origin');
    next(
      (origin && !config.allowedOrigins.includes(origin)) ||
        req.get('Sec-Fetch-Site') === 'cross-site'
        ? new ForbiddenError()
        : undefined,
    );
  });
  router.post(
    '/api/v1/auth/password-reset/request',
    allowBodyFields('email'),
    body('email').isString().bail().trim().isLength({ max: 254 }).isEmail().toLowerCase(),
    validate,
    protection?.resetLimit ?? noLimit,
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({
        where: { email: req.body.email },
        select: { id: true, email: true, isActive: true },
      });
      const token = randomBytes(32).toString('hex');
      if (user?.isActive)
        await db.$transaction(async (tx) => {
          await lockUser(tx, user.id);
          await tx.passwordResetToken.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: new Date() },
          });
          await tx.passwordResetToken.create({
            data: {
              userId: user.id,
              tokenHash: hashRefreshToken(token),
              expiresAt: new Date(Date.now() + 1800000),
            },
          });
          await appendUserEvent(
            tx,
            user.id,
            'user.password.reset.requested',
            {
              userId: user.id,
              email: user.email,
              encryptedToken: encryptResetToken(token, config.serviceToken),
            },
            req.correlationId!,
          );
        });
      res.status(202).json({
        data: { message: 'If the account exists, password reset instructions will be sent.' },
      });
    }),
  );
  router.post(
    '/api/v1/auth/password-reset/confirm',
    allowBodyFields('token', 'password'),
    body('token').isString().bail().isHexadecimal().isLength({ min: 64, max: 64 }),
    body('password').custom(isAcceptablePassword),
    validate,
    asyncRoute(async (req, res) => {
      const passwordHash = await bcrypt.hash(req.body.password, config.bcryptRounds);
      const initial = await db.passwordResetToken.findUnique({
        where: { tokenHash: hashRefreshToken(req.body.token) },
      });
      if (!initial) throw new ValidationError('Invalid or expired reset token');
      await db.$transaction(async (tx) => {
        await lockUser(tx, initial.userId);
        const reset = await tx.passwordResetToken.findUnique({ where: { id: initial.id } });
        const user = await tx.user.findUniqueOrThrow({ where: { id: initial.userId } });
        if (!reset || reset.usedAt || reset.expiresAt <= new Date() || !user.isActive)
          throw new ValidationError('Invalid or expired reset token');
        await tx.passwordResetToken.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        await tx.user.update({
          where: { id: user.id },
          data: { passwordHash, failedLoginAttempts: 0, lockedUntil: null },
        });
        await tx.refreshToken.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await appendUserEvent(
          tx,
          user.id,
          'user.password.changed',
          { userId: user.id, email: user.email },
          req.correlationId!,
        );
      });
      res.status(204).end();
    }),
  );
  router.patch(
    '/api/v1/users/me/password',
    authenticate({ secret: config.jwtSecret }),
    allowBodyFields('oldPassword', 'password'),
    body('oldPassword').isString().bail().isLength({ min: 1, max: 100 }),
    body('password').custom(isAcceptablePassword),
    validate,
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({ where: { id: req.user!.id } });
      if (!user?.isActive) throw new UnauthorizedError();
      if (!(await bcrypt.compare(req.body.oldPassword, user.passwordHash)))
        throw new UnauthorizedError('Invalid current password', 'INVALID_CURRENT_PASSWORD');
      const passwordHash = await bcrypt.hash(req.body.password, config.bcryptRounds);
      await db.$transaction(async (tx) => {
        await lockUser(tx, user.id);
        const current = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
        if (current.passwordHash !== user.passwordHash || !current.isActive)
          throw new UnauthorizedError();
        await tx.user.update({
          where: { id: user.id },
          data: { passwordHash, failedLoginAttempts: 0, lockedUntil: null },
        });
        await tx.passwordResetToken.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        await tx.refreshToken.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await appendUserEvent(
          tx,
          user.id,
          'user.password.changed',
          { userId: user.id, email: user.email },
          req.correlationId!,
        );
      });
      res.status(204).end();
    }),
  );
  return router;
}
