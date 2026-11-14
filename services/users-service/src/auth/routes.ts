import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import { Router, type CookieOptions, type Request, type RequestHandler } from 'express';
import { body, validationResult } from 'express-validator';
import {
  authenticate,
  allowBodyFields,
  issueAccessToken,
  createLogger,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { Logger } from 'pino';
import { createSession, rotateSession, revokeSession, hashRefreshToken } from './sessions.ts';
import { appendUserEvent, lockUser } from '../events.ts';
import { isAcceptablePassword, noLimit, type LoginProtection } from './protection.ts';
import type { UsersConfig } from '../config/env.ts';

const publicSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  emailVerified: true,
} as const;
const cookie = (req: Request, name: string): string | undefined => {
  const value = req.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  try {
    return value === undefined ? undefined : decodeURIComponent(value);
  } catch {
    return undefined;
  }
};
const equal = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const validate: RequestHandler = (req, _res, next) => {
  const errors = validationResult(req);
  // Never echo submitted passwords in validation errors.
  next(
    errors.isEmpty()
      ? undefined
      : new ValidationError(
          'Invalid input',
          errors.array().map((error) => ({
            field: error.type === 'field' ? error.path : 'body',
            message: error.msg,
          })),
        ),
  );
};
const asyncRoute =
  (handler: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export async function createAuthRouter(
  db: PrismaClient,
  config: UsersConfig,
  logger: Pick<Logger, 'warn'> = createLogger(),
  protection?: LoginProtection,
): Promise<Router> {
  const router = Router();
  // Missing accounts still pay the same bcrypt comparison cost.
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), config.bcryptRounds);
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.nodeEnv === 'production',
    path: '/api/v1/auth',
  };
  const csrfOptions: CookieOptions = { ...cookieOptions, httpOnly: false, path: '/' };
  const signCsrf = (familyId: string, nonce: string) =>
    createHmac('sha256', config.jwtSecret).update(`csrf:${familyId}:${nonce}`).digest('hex');
  const originGuard: RequestHandler = (req, _res, next) => {
    const origin = req.get('Origin');
    if (
      (origin && !config.allowedOrigins.includes(origin)) ||
      req.get('Sec-Fetch-Site') === 'cross-site'
    )
      return next(new ForbiddenError());
    next();
  };
  const checkCsrf = (req: Request, familyId: string): void => {
    const csrfCookie = cookie(req, 'csrf_token');
    const header = req.get('X-CSRF-Token');
    const [nonce, signature, extra] = (header ?? '').split('.');
    if (
      !header ||
      !csrfCookie ||
      !equal(header, csrfCookie) ||
      !nonce ||
      !signature ||
      extra !== undefined ||
      !equal(signature, signCsrf(familyId, nonce))
    )
      throw new ForbiddenError('Invalid CSRF token');
  };
  router.post(
    '/api/v1/auth/refresh',
    allowBodyFields(),
    originGuard,
    asyncRoute(async (req, res) => {
      const rawToken = cookie(req, 'refresh_token');
      const result = rawToken
        ? await rotateSession(
            db,
            hashRefreshToken(rawToken),
            config.refreshTokenDays,
            { userAgent: req.get('User-Agent')?.slice(0, 512), ipAddress: req.ip },
            (familyId) => checkCsrf(req, familyId),
          )
        : { status: 'invalid' as const };
      if (result.status !== 'ok') {
        if (result.status === 'reuse')
          logger.warn(
            { userId: result.userId, familyId: result.familyId, correlationId: req.correlationId },
            'Refresh token reuse detected',
          );
        res.clearCookie('refresh_token', cookieOptions);
        res.clearCookie('csrf_token', csrfOptions);
        throw new UnauthorizedError('Invalid or expired refresh token');
      }
      const maxAge = config.refreshTokenDays * 86400000;
      const nonce = randomBytes(32).toString('hex');
      res.cookie('refresh_token', result.token, { ...cookieOptions, maxAge });
      res.cookie('csrf_token', `${nonce}.${signCsrf(result.familyId, nonce)}`, {
        ...csrfOptions,
        maxAge,
      });
      const accessToken = issueAccessToken(
        { id: result.userId, role: result.role },
        config.jwtSecret,
      );
      res.json({ data: { accessToken, expiresIn: 900 } });
    }),
  );
  router.post(
    '/api/v1/auth/register',
    allowBodyFields('email', 'password', 'firstName', 'lastName'),
    originGuard,
    body('email').isString().bail().trim().isLength({ max: 254 }).isEmail().toLowerCase(),
    body('password').isString().bail().isLength({ min: 10 }).custom(isAcceptablePassword),
    body('firstName').isString().bail().trim().isLength({ min: 1, max: 100 }),
    body('lastName').isString().bail().trim().isLength({ min: 1, max: 100 }),
    validate,
    protection?.registrationLimit ?? noLimit,
    asyncRoute(async (req, res) => {
      const passwordHash = await bcrypt.hash(req.body.password, config.bcryptRounds);
      const user = await db.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email: req.body.email,
            firstName: req.body.firstName,
            lastName: req.body.lastName,
            passwordHash,
          },
          select: publicSelect,
        });
        const eventId = randomUUID();
        await tx.outboxEvent.create({
          data: {
            id: eventId,
            aggregateId: created.id,
            sequence: 1,
            type: 'user.registered',
            payload: {
              eventId,
              type: 'user.registered',
              version: 1,
              occurredAt: new Date().toISOString(),
              correlationId: req.correlationId!,
              producer: 'users-service',
              payload: { userId: created.id, email: created.email, firstName: created.firstName },
            },
          },
        });
        return created;
      });
      res.status(201).json({ data: { user } });
    }),
  );
  router.post(
    '/api/v1/auth/login',
    allowBodyFields('email', 'password'),
    originGuard,
    body('email').isString().bail().trim().isLength({ max: 254 }).isEmail().toLowerCase(),
    body('password')
      .isString()
      .bail()
      .isLength({ min: 1 })
      .custom((value) => Buffer.byteLength(value, 'utf8') <= 72),
    validate,
    protection?.middleware ?? noLimit,
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({ where: { email: req.body.email } });
      const matches = await bcrypt.compare(req.body.password, user?.passwordHash ?? dummyHash);
      let allowed = false;
      if (user)
        allowed = await db.$transaction(async (tx) => {
          await lockUser(tx, user.id);
          const current = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
          const now = new Date();
          if (!current.isActive || (current.lockedUntil && current.lockedUntil > now)) return false;
          if (!matches || current.passwordHash !== user.passwordHash) {
            const attempts = (current.lockedUntil ? 0 : current.failedLoginAttempts) + 1;
            await tx.user.update({
              where: { id: user.id },
              data: {
                failedLoginAttempts: attempts,
                lockedUntil: attempts >= 10 ? new Date(now.getTime() + 1800000) : null,
              },
            });
            if (attempts >= 10)
              await appendUserEvent(
                tx,
                user.id,
                'user.account.locked',
                { userId: user.id, email: user.email, firstName: user.firstName },
                req.correlationId!,
              );
            return false;
          }
          await tx.user.update({
            where: { id: user.id },
            data: { failedLoginAttempts: 0, lockedUntil: null },
          });
          return true;
        });
      if (!user || !allowed) {
        logger.warn(
          { userId: user?.id, ipAddress: req.ip, correlationId: req.correlationId },
          'Login failed',
        );
        throw new UnauthorizedError('Invalid email or password');
      }
      await protection?.reset(req);
      const { token: rawToken, familyId } = await createSession(
        db,
        user.id,
        config.refreshTokenDays,
        { userAgent: req.get('User-Agent')?.slice(0, 512), ipAddress: req.ip },
        user.passwordHash,
      );
      const maxAge = config.refreshTokenDays * 86400000;
      const nonce = randomBytes(32).toString('hex');
      res.cookie('refresh_token', rawToken, { ...cookieOptions, maxAge });
      res.cookie('csrf_token', `${nonce}.${signCsrf(familyId, nonce)}`, { ...csrfOptions, maxAge });
      const accessToken = issueAccessToken({ id: user.id, role: user.role }, config.jwtSecret);
      const publicUser = Object.fromEntries(
        Object.keys(publicSelect).map((key) => [key, user[key as keyof typeof publicSelect]]),
      );
      res.json({ data: { accessToken, expiresIn: 900, user: publicUser } });
    }),
  );
  router.post(
    '/api/v1/auth/logout',
    allowBodyFields(),
    originGuard,
    asyncRoute(async (req, res) => {
      const rawToken = cookie(req, 'refresh_token');
      if (rawToken)
        await revokeSession(db, hashRefreshToken(rawToken), (familyId) => checkCsrf(req, familyId));
      res.clearCookie('refresh_token', cookieOptions);
      res.clearCookie('csrf_token', csrfOptions);
      res.status(204).end();
    }),
  );
  router.get(
    '/api/v1/users/me',
    authenticate({ secret: config.jwtSecret }),
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({
        where: { id: req.user!.id },
        select: { ...publicSelect, isActive: true },
      });
      if (!user?.isActive) throw new UnauthorizedError();
      const dto = Object.fromEntries(
        Object.keys(publicSelect).map((key) => [key, user[key as keyof typeof publicSelect]]),
      );
      res.json({ data: { user: dto } });
    }),
  );
  router.get(
    '/internal/users/:id/contact',
    (req, _res, next) => {
      const token = req.get('X-Service-Token') ?? '';
      next(equal(token, config.serviceToken) ? undefined : new ForbiddenError());
    },
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({
        where: { id: req.params.id },
        select: { id: true, email: true, firstName: true, role: true, isActive: true },
      });
      if (!user) throw new NotFoundError();
      res.json({ data: user });
    }),
  );
  return router;
}
