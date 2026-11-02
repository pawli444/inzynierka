import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Router, type CookieOptions, type Request, type RequestHandler } from 'express';
import { body, validationResult } from 'express-validator';
import {
  authenticate,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { UsersConfig } from '../config/env.ts';

const publicSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  emailVerified: true,
} as const;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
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

export async function createAuthRouter(db: PrismaClient, config: UsersConfig): Promise<Router> {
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
  router.post(
    '/api/v1/auth/register',
    originGuard,
    body('email').isString().bail().trim().isLength({ max: 254 }).isEmail().toLowerCase(),
    body('password')
      .isString()
      .bail()
      .isLength({ min: 10 })
      .custom((value) => Buffer.byteLength(value, 'utf8') <= 72),
    body('firstName').isString().bail().trim().isLength({ min: 1, max: 100 }),
    body('lastName').isString().bail().trim().isLength({ min: 1, max: 100 }),
    validate,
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
    originGuard,
    body('email').isString().bail().trim().isLength({ max: 254 }).isEmail().toLowerCase(),
    body('password')
      .isString()
      .bail()
      .isLength({ min: 1 })
      .custom((value) => Buffer.byteLength(value, 'utf8') <= 72),
    validate,
    asyncRoute(async (req, res) => {
      const user = await db.user.findUnique({ where: { email: req.body.email } });
      const matches = await bcrypt.compare(req.body.password, user?.passwordHash ?? dummyHash);
      if (!user || !matches || !user.isActive)
        throw new UnauthorizedError('Invalid email or password');
      const rawToken = randomBytes(32).toString('hex');
      const familyId = randomUUID();
      const maxAge = config.refreshTokenDays * 86400000;
      await db.refreshToken.create({
        data: {
          userId: user.id,
          familyId,
          tokenHash: hash(rawToken),
          expiresAt: new Date(Date.now() + maxAge),
          userAgent: req.get('User-Agent')?.slice(0, 512),
          ipAddress: req.ip,
        },
      });
      const nonce = randomBytes(32).toString('hex');
      res.cookie('refresh_token', rawToken, { ...cookieOptions, maxAge });
      res.cookie('csrf_token', `${nonce}.${signCsrf(familyId, nonce)}`, { ...csrfOptions, maxAge });
      const accessToken = jwt.sign({ role: user.role }, config.jwtSecret, {
        subject: user.id,
        algorithm: 'HS256',
        expiresIn: 900,
      });
      const publicUser = Object.fromEntries(
        Object.keys(publicSelect).map((key) => [key, user[key as keyof typeof publicSelect]]),
      );
      res.json({ data: { accessToken, expiresIn: 900, user: publicUser } });
    }),
  );
  router.post(
    '/api/v1/auth/logout',
    originGuard,
    asyncRoute(async (req, res) => {
      const rawToken = cookie(req, 'refresh_token');
      if (rawToken) {
        const session = await db.refreshToken.findUnique({ where: { tokenHash: hash(rawToken) } });
        if (session) {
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
            !equal(signature, signCsrf(session.familyId, nonce))
          )
            throw new ForbiddenError('Invalid CSRF token');
          await db.refreshToken.updateMany({
            where: { familyId: session.familyId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }
      }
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
        select: { id: true, email: true, firstName: true },
      });
      if (!user) throw new NotFoundError();
      res.json({ data: user });
    }),
  );
  return router;
}
