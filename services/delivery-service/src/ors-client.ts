import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import { z } from 'zod';
import { mapPointSchema } from '@nutriplan/contracts';
import type { OrsConfig } from './ors-config.ts';
export const pointSchema = mapPointSchema;
export type Point = z.infer<typeof pointSchema>; // [longitude, latitude]
const quotaScript = `local minute=tonumber(redis.call('GET',KEYS[1]) or '0'); local day=tonumber(redis.call('GET',KEYS[2]) or '0'); if day>=tonumber(ARGV[2]) then return -1 end; if minute>=tonumber(ARGV[1]) then return math.max(1,redis.call('PTTL',KEYS[1])) end; if redis.call('INCR',KEYS[1])==1 then redis.call('PEXPIRE',KEYS[1],61000) end; if redis.call('INCR',KEYS[2])==1 then redis.call('EXPIRE',KEYS[2],172800) end; return 0`;
export class OrsUnavailable extends Error {}
class Retryable extends Error {
  constructor(readonly delayMs: number) {
    super('ORS temporarily unavailable');
  }
}
type Endpoint = 'matrix' | 'geocoding';
const geometrySchema = z.array(pointSchema).min(2).max(50_000);
const directionsSchema = z.object({
  features: z
    .array(
      z.object({
        geometry: z.object({ type: z.literal('LineString'), coordinates: geometrySchema }),
      }),
    )
    .min(1),
});
interface ClientOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
export class OrsClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly lanes: Record<Endpoint, Promise<void>> = {
    matrix: Promise.resolve(),
    geocoding: Promise.resolve(),
  };
  private readonly nextAt: Record<Endpoint, number> = { matrix: 0, geocoding: 0 };
  private readonly account: string;
  constructor(
    readonly config: OrsConfig,
    private readonly redis: Redis,
    options: ClientOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.account = createHash('sha256')
      .update(config.apiKey ?? 'unconfigured')
      .digest('hex')
      .slice(0, 16);
  }
  private async permit(kind: Endpoint | 'directions') {
    const now = this.now(),
      date = new Date(now).toISOString(),
      minute = date.slice(0, 16),
      day = date.slice(0, 10);
    const perMinute = this.config[`${kind}PerMinute`];
    const perDay = this.config[`${kind}Daily`];
    const result = Number(
      await this.redis.eval(
        quotaScript,
        2,
        `ors:quota:${this.account}:${kind}:minute:${minute}`,
        `ors:quota:${this.account}:${kind}:day:${day}`,
        perMinute,
        perDay,
      ),
    );
    if (result !== 0) throw new OrsUnavailable('ORS request quota exhausted');
    if (kind === 'directions') return;
    const wait = Math.max(0, this.nextAt[kind] - now);
    if (wait > this.config.queueWaitMs) throw new OrsUnavailable('ORS request queue full');
    if (wait) await this.sleep(wait);
    this.nextAt[kind] = this.now() + Math.ceil(60000 / perMinute);
  }
  private request(kind: Endpoint, url: URL, body?: unknown): Promise<unknown> {
    const work = this.lanes[kind].then(async () => {
      if (!this.config.apiKey) throw new OrsUnavailable('ORS is not configured');
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await this.permit(kind);
          const response = await this.fetchImpl(url, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: this.config.apiKey, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(this.config.timeoutMs),
          });
          if (response.status === 429 || response.status >= 500) {
            const retry = Number(response.headers.get('Retry-After'));
            throw new Retryable(
              Math.max(
                1000 * 2 ** attempt,
                Number.isFinite(retry) && retry > 0
                  ? Math.min(retry * 1000, this.config.queueWaitMs)
                  : 0,
              ),
            );
          }
          if (!response.ok) throw new OrsUnavailable('ORS request rejected');
          return await response.json();
        } catch (error) {
          if (error instanceof OrsUnavailable) throw error;
          if (attempt === 2) throw new OrsUnavailable('ORS unavailable after retries');
          const wait = error instanceof Retryable ? error.delayMs : 1000 * 2 ** attempt;
          await this.sleep(wait);
        }
      }
      throw new OrsUnavailable('ORS unavailable');
    });
    this.lanes[kind] = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }
  async matrix(points: Point[]) {
    const raw = await this.request(
      'matrix',
      new URL(`${this.config.matrixUrl}/v2/matrix/driving-car`),
      { locations: points, metrics: ['distance', 'duration'], units: 'm' },
    );
    const n = points.length,
      grid = z.array(z.array(z.number().finite().nonnegative()).length(n)).length(n);
    return z.object({ distances: grid, durations: grid }).parse(raw);
  }
  async directions(points: Point[]) {
    if (this.config.mock) return { source: 'MOCK' as const, coordinates: points };
    const fallback = { source: 'DIRECT' as const, coordinates: points };
    if (!this.config.apiKey || points.length > this.config.directionsMaxPoints) return fallback;
    const hash = createHash('sha256')
      .update(JSON.stringify([this.config.matrixUrl, 'driving-car', points]))
      .digest('hex');
    const key = `ors:directions:v1:${this.account}:${hash}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        try {
          const parsed = geometrySchema.safeParse(JSON.parse(cached));
          if (parsed.success) return { source: 'ORS' as const, coordinates: parsed.data };
        } catch {
          // Rebuild corrupt cached geometry from the provider.
        }
      }
      await this.permit('directions');
      const response = await this.fetchImpl(
        new URL(`${this.config.matrixUrl}/v2/directions/driving-car/geojson`),
        {
          method: 'POST',
          headers: { Authorization: this.config.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: points, instructions: false }),
          signal: AbortSignal.timeout(Math.min(3000, this.config.timeoutMs)),
        },
      );
      if (!response.ok) return fallback;
      const { features } = directionsSchema.parse(await response.json());
      const coordinates = features[0].geometry.coordinates;
      await this.redis.set(key, JSON.stringify(coordinates), 'EX', 86400).catch(() => {});
      return { source: 'ORS' as const, coordinates };
    } catch {
      return fallback;
    }
  }
  async geocode(address: {
    street: string;
    city: string;
    postalCode: string;
  }): Promise<Point | null> {
    if (this.config.mock) return null; // Mock mode never invents an address location.
    const url = new URL(`${this.config.geocodingUrl}/search`);
    url.searchParams.set('text', `${address.street}, ${address.postalCode} ${address.city}`);
    url.searchParams.set('layers', 'address');
    url.searchParams.set('boundary.country', 'POL');
    url.searchParams.set('size', '1');
    const raw = await this.request('geocoding', url);
    const result = z
      .object({
        features: z.array(
          z.object({
            geometry: z.object({ type: z.literal('Point'), coordinates: pointSchema }),
            properties: z.object({
              confidence: z.number().min(0).max(1),
              layer: z.string(),
              country_a: z.string(),
              postalcode: z.string().optional(),
            }),
          }),
        ),
      })
      .safeParse(raw);
    if (!result.success) return null;
    const match = result.data.features[0];
    if (
      !match ||
      match.properties.layer !== 'address' ||
      match.properties.country_a !== 'POL' ||
      match.properties.confidence < 0.8 ||
      match.properties.postalcode?.replace(/[-\s]/g, '') !==
        address.postalCode.replace(/[-\s]/g, '')
    )
      return null;
    return match.geometry.coordinates;
  }
}
