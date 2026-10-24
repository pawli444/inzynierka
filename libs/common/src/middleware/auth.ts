import jwt from 'jsonwebtoken';
import type { Request, RequestHandler } from 'express';
import { ForbiddenError, UnauthorizedError } from '../errors.ts';

export function authenticate({
  secret = process.env.JWT_SECRET,
}: { secret?: string } = {}): RequestHandler {
  return (req, _res, next) => {
    const authorization = req.get('Authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization);

    if (!match || !secret) return next(new UnauthorizedError());

    try {
      const payload = jwt.verify(match[1], secret, { algorithms: ['HS256'] });
      const subject = typeof payload === 'object' ? payload.sub : undefined;
      const role = typeof payload === 'object' ? payload.role : undefined;
      if (typeof subject !== 'string' || typeof role !== 'string') {
        return next(new UnauthorizedError('Invalid access token'));
      }
      req.user = { id: subject, role };
      return next();
    } catch {
      return next(new UnauthorizedError('Invalid or expired access token'));
    }
  };
}

export function requireRole(...roles: string[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError());
    return next();
  };
}

export function requireOwnership(
  getOwnerId: (req: Request) => string | undefined | Promise<string | undefined>,
): RequestHandler {
  if (typeof getOwnerId !== 'function') {
    throw new TypeError('requireOwnership expects a getOwnerId function');
  }

  return async (req, _res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      if (req.user.role === 'ADMIN') return next();
      const ownerId = await getOwnerId(req);
      if (ownerId !== req.user.id) throw new ForbiddenError();
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
