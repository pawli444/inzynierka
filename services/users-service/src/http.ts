import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { validationResult } from 'express-validator';
import { ForbiddenError, ValidationError } from '@nutriplan/common';
export const asyncRoute =
  (handler: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
export const validate: RequestHandler = (req, _res, next) => {
  const errors = validationResult(req);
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
export const internalGuard =
  (secret: string): RequestHandler =>
  (req, _res, next) => {
    const provided = req.get('X-Service-Token') ?? '';
    next(
      Buffer.byteLength(provided) === Buffer.byteLength(secret) &&
        timingSafeEqual(Buffer.from(provided), Buffer.from(secret))
        ? undefined
        : new ForbiddenError(),
    );
  };
