export interface OrsConfig {
  apiKey?: string;
  matrixUrl: string;
  geocodingUrl: string;
  mock: boolean;
  matrixDaily: number;
  matrixPerMinute: number;
  geocodingDaily: number;
  geocodingPerMinute: number;
  directionsDaily: number;
  directionsPerMinute: number;
  directionsMaxPoints: number;
  maxPairs: number;
  timeoutMs: number;
  queueWaitMs: number;
  fallbackSpeedKmh: number;
}
export function loadOrsConfig(env: NodeJS.ProcessEnv = process.env): OrsConfig {
  const integer = (key: string, fallback: number, min = 1) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid ${key}`);
    return value;
  };
  const endpoint = (key: string, fallback: string) => {
    const url = new URL(env[key] ?? fallback);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error(`Invalid ${key}`);
    return url.toString().replace(/\/$/, '');
  };
  if (env.ORS_MOCK !== undefined && !['true', 'false'].includes(env.ORS_MOCK))
    throw new Error('Invalid ORS_MOCK');
  return {
    apiKey: env.ORS_API_KEY || undefined,
    matrixUrl: endpoint('ORS_BASE_URL', 'https://api.heigit.org/openrouteservice'),
    geocodingUrl: endpoint('ORS_GEOCODING_BASE_URL', 'https://api.heigit.org/pelias/v1'),
    mock: env.ORS_MOCK === 'true',
    matrixDaily: integer('ORS_MATRIX_DAILY_LIMIT', 500),
    matrixPerMinute: integer('ORS_MATRIX_MINUTE_LIMIT', 40),
    geocodingDaily: integer('ORS_GEOCODING_DAILY_LIMIT', 3000),
    geocodingPerMinute: integer('ORS_GEOCODING_MINUTE_LIMIT', 100),
    directionsDaily: integer('ORS_DIRECTIONS_DAILY_LIMIT', 100),
    directionsPerMinute: integer('ORS_DIRECTIONS_MINUTE_LIMIT', 10),
    directionsMaxPoints: integer('ORS_DIRECTIONS_MAX_POINTS', 50, 2),
    maxPairs: integer('ORS_MATRIX_MAX_PAIRS', 3500),
    timeoutMs: integer('ORS_TIMEOUT_MS', 5000),
    queueWaitMs: integer('ORS_MAX_QUEUE_WAIT_MS', 5000),
    fallbackSpeedKmh: integer('ORS_FALLBACK_SPEED_KMH', 25),
  };
}
