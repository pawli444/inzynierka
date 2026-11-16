import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';

interface AppErrorOptions {
  statusCode?: number;
  code?: string;
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  readonly isOperational: boolean;

  constructor(
    message: string,
    { statusCode = 500, code = 'INTERNAL_ERROR', details, cause }: AppErrorOptions = {},
  ) {
    super(message, cause ? { cause } : undefined);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Invalid input', details?: unknown) {
    super(message, { statusCode: 400, code: 'VALIDATION_ERROR', details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', code = 'UNAUTHORIZED') {
    super(message, { statusCode: 401, code });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied') {
    super(message, { statusCode: 403, code: 'FORBIDDEN' });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, { statusCode: 404, code: 'NOT_FOUND' });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', details?: unknown) {
    super(message, { statusCode: 409, code: 'CONFLICT', details });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests', details?: unknown) {
    super(message, { statusCode: 429, code: 'RATE_LIMITED', details });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable') {
    super(message, { statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'charset.unsupported' || error.type === 'encoding.unsupported')
      return new AppError('Unsupported request encoding', {
        statusCode: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
      });
    if (error.type === 'request.aborted' || error.type === 'request.size.invalid')
      return new ValidationError('Invalid request body');
    if (error.type === 'entity.verify.failed') return new ValidationError('Invalid text encoding');
    if (error.type === 'entity.parse.failed') return new ValidationError('Invalid JSON body');
    if (error.type === 'entity.too.large')
      return new AppError('Request body too large', { statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === 400 &&
    'code' in error &&
    (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR')
  )
    return new ValidationError('Invalid compressed request body');

  const code = getErrorCode(error);
  if (code === 'P2002' || code === '23505') {
    return new ConflictError('Resource already exists');
  }

  if (code === 'P2025' || code === '02000') {
    return new NotFoundError();
  }

  return new AppError('Unexpected error', { cause: error });
}

export function createErrorHandler({
  logger: requestLogger,
}: { logger?: Pick<Logger, 'error'> } = {}): ErrorRequestHandler {
  return (error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);

    const normalized = normalizeError(error);
    const incomingCorrelationId = req.headers['x-correlation-id'];
    const correlationId =
      req.correlationId ??
      (typeof incomingCorrelationId === 'string' ? incomingCorrelationId : null);
    const production = process.env.NODE_ENV === 'production';

    if (normalized.statusCode >= 500) {
      requestLogger?.error({ err: error, correlationId, code: normalized.code }, 'Request failed');
    }

    const response: {
      error: {
        code: string;
        message: string;
        correlationId: string | null;
        details?: unknown;
        stack?: string;
      };
    } = {
      error: {
        code: normalized.code,
        message:
          production && normalized.statusCode >= 500 ? 'Internal server error' : normalized.message,
        correlationId,
      },
    };

    if (normalized.details !== undefined) response.error.details = normalized.details;
    if (!production && normalized.statusCode >= 500 && error instanceof Error) {
      response.error.stack = error.stack;
    }

    return res.status(normalized.statusCode).json(response);
  };
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError(`Route not found: ${req.method} ${req.path}`));
}

export function mapDatabaseError(error: unknown): AppError {
  return normalizeError(error);
}
