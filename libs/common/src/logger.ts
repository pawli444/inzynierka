import pino, { type DestinationStream, type Logger } from 'pino';

interface LoggerOptions {
  service?: string;
  level?: string;
  destination?: DestinationStream;
}

const redactPaths = [
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'accessToken',
  'authorization',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.refreshToken',
  '*.accessToken',
];

export function createLogger({
  service = process.env.SERVICE_NAME ?? 'nutriplan',
  level,
  destination,
}: LoggerOptions = {}): Logger {
  return pino(
    {
      name: service,
      level: level ?? process.env.LOG_LEVEL ?? 'info',
      redact: {
        paths: redactPaths,
        censor: '[REDACTED]',
      },
      base: { service },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}

export const logger = createLogger();
