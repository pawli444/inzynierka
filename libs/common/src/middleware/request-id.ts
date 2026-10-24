import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const safeCorrelationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const incoming = req.get('X-Correlation-Id');
  const correlationId = incoming && safeCorrelationId.test(incoming) ? incoming : randomUUID();
  req.correlationId = correlationId;
  res.set('X-Correlation-Id', correlationId);
  next();
};
