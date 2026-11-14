import type { RequestHandler } from 'express';
import { ValidationError } from '../errors.ts';
export function allowBodyFields(...allowed: string[]): RequestHandler {
  const names = new Set(allowed);
  return (req, _res, next) => {
    const body: unknown = req.body === undefined ? {} : req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return next(new ValidationError('Request body must be an object'));
    const unexpected = Object.keys(body).filter((key) => !names.has(key));
    return next(
      unexpected.length
        ? new ValidationError('Unexpected fields in request body', {
            fields: unexpected.slice(0, 20).map((key) => key.slice(0, 80)),
          })
        : undefined,
    );
  };
}
/** Bounded iterative traversal; signed/raw buffers are verified by their own protocol. */
export const validateRequestData: RequestHandler = (req, _res, next) => {
  if (/\0|%00/i.test(req.path)) return next(new ValidationError('Invalid request path'));
  const pending: { value: unknown; depth: number }[] = [
    { value: req.query, depth: 0 },
    { value: req.params, depth: 0 },
  ];
  if (req.body !== undefined && !Buffer.isBuffer(req.body))
    pending.push({ value: req.body, depth: 0 });
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (
      depth > 32 ||
      (typeof value === 'number' && !Number.isFinite(value)) ||
      (typeof value === 'string' && (value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)))
    )
      return next(new ValidationError('Invalid request value or nesting depth'));
    if (value && typeof value === 'object')
      for (const [key, child] of Object.entries(value)) {
        if (key.includes('\0') || /[\uD800-\uDFFF]/u.test(key))
          return next(new ValidationError('Invalid request key'));
        pending.push({ value: child, depth: depth + 1 });
      }
  }
  return next();
};

/** Validate upload bytes before the text parser can replace malformed UTF-8. */
export function verifyUtf8(_req: unknown, _res: unknown, bytes: Buffer) {
  new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
