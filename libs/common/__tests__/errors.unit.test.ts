import express from 'express';
import request from 'supertest';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
  createErrorHandler,
  notFoundHandler,
  normalizeError,
} from '../src/errors.ts';
import { requestIdMiddleware } from '../src/middleware/request-id.ts';

describe('shared API errors', () => {
  it.each([
    [new AppError('Unexpected error'), 500, 'INTERNAL_ERROR'],
    [new ValidationError('Bad input'), 400, 'VALIDATION_ERROR'],
    [new UnauthorizedError(), 401, 'UNAUTHORIZED'],
    [new ForbiddenError(), 403, 'FORBIDDEN'],
    [new NotFoundError(), 404, 'NOT_FOUND'],
    [new ConflictError(), 409, 'CONFLICT'],
    [new RateLimitError(), 429, 'RATE_LIMITED'],
    [new ServiceUnavailableError(), 503, 'SERVICE_UNAVAILABLE'],
  ])('maps %s to %i / %s', (error, statusCode, code) => {
    expect(error.statusCode).toBe(statusCode);
    expect(error.code).toBe(code);
  });

  it.each([
    ['P2002', ConflictError],
    ['23505', ConflictError],
    ['P2025', NotFoundError],
    ['02000', NotFoundError],
  ])('maps database error %s to the public API', (code, errorType) => {
    expect(normalizeError({ code })).toBeInstanceOf(errorType);
  });

  it('returns the common error envelope and correlation id', async () => {
    const app = express();
    const requestId = '4ddc331f-8da4-4c60-bca9-78102ac403a2';
    app.use(requestIdMiddleware);
    app.get('/fail', (_req, _res, next) => next(new ValidationError('Invalid email')));
    app.use(createErrorHandler());

    await request(app)
      .get('/fail')
      .set('X-Correlation-Id', requestId)
      .expect(400)
      .expect('X-Correlation-Id', requestId)
      .expect(({ body }) => {
        expect(body).toEqual({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid email',
            correlationId: requestId,
          },
        });
      });
  });

  it('does not expose unexpected error messages or stacks in production', async () => {
    const previousEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const app = express();
    const requestId = '4ddc331f-8da4-4c60-bca9-78102ac403a2';
    app.use(requestIdMiddleware);
    app.get('/fail', (_req, _res, next) => next(new Error('database password leaked')));
    app.use(createErrorHandler());

    try {
      await request(app)
        .get('/fail')
        .set('X-Correlation-Id', requestId)
        .expect(500)
        .expect({
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Internal server error',
            correlationId: requestId,
          },
        });
    } finally {
      if (previousEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnvironment;
    }
  });

  it('returns a standard 404 for unknown routes', async () => {
    const app = express();
    app.use(requestIdMiddleware);
    app.use(notFoundHandler);
    app.use(createErrorHandler());
    await request(app).get('/missing').expect(404);
  });
});
