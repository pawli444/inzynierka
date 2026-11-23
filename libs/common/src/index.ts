export {
  AppError,
  ConflictError,
  ForbiddenError,
  mapDatabaseError,
  normalizeError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
  createErrorHandler,
  notFoundHandler,
} from './errors.ts';
export { createLogger, logger } from './logger.ts';
export {
  authenticate,
  requireOwnership,
  requireRole,
  requestIdMiddleware,
} from './middleware/index.ts';
export { getRedisClient, createRedisClient, closeRedisClient } from './redis.ts';
export { EventBus } from './event-bus.ts';
export { replayOutboxes, inspectReplayWindow, type ReplaySource } from './outbox-replay.ts';
export {
  consumeStoredEvent,
  redriveDeadLetter,
  consumerFailureSchemaSql,
  createSqlAdapter,
  cleanupProcessedEvents,
} from './stream-consumer.ts';
export {
  publishOutbox,
  cleanupPublishedOutbox,
  outboxMetrics,
  type OutboxMetrics,
} from './outbox.ts';
export { createRedisRateLimiter } from './rate-limiter.ts';
export { createInternalClient } from './internal-client.ts';
export { paginationMeta, paginatedResponse } from './pagination.ts';
export { attachServiceMetrics } from './metrics.ts';
export { attachApiDocs } from './api-docs.ts';

export { encryptResetToken, decryptResetToken } from './security/email-secrets.ts';

export { apiSecurityHeaders, apiCors } from './security/http.ts';

export {
  issueAccessToken,
  verifyAccessToken,
  ACCESS_TOKEN_ISSUER,
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_TTL_SECONDS,
} from './security/access-token.ts';

export { allowBodyFields, validateRequestData, verifyUtf8 } from './security/input.ts';
