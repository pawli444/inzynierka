import { createHash } from 'node:crypto';
import type { CandidateMeal, OptimizationProfile, OptimizerRules } from '../domain/types.ts';
import {
  hardFilterMeals,
  selectMealPool,
  getCachedPreferenceVector,
  type PoolSelectionResult,
} from '../filtering/content-based.ts';

export interface PoolCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>;
}
export const POOL_SELECTION_VERSION = 'stratified-cbf-v1';
export const poolUserScope = (userId: string) =>
  createHash('sha256').update(userId).digest('hex').slice(0, 24);

export interface PoolCacheInput {
  userId: string;
  profileVersion: number;
  menuVersion: number;
  profile: OptimizationProfile;
  rules: OptimizerRules;
  meals: CandidateMeal[];
  seed: string;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => `${JSON.stringify(key)}:${stable(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function poolCacheKey(input: PoolCacheInput): string {
  const hash = createHash('sha256')
    .update(
      stable({
        userId: input.userId,
        profileVersion: input.profileVersion,
        menuVersion: input.menuVersion,
        profile: input.profile,
        rules: input.rules,
        seed: input.seed,
        selectionVersion: POOL_SELECTION_VERSION,
      }),
    )
    .digest('hex');
  return `recommendations:pool:${poolUserScope(input.userId)}:${hash}`;
}

export async function cachedMealPool(
  input: PoolCacheInput,
  cache?: PoolCache,
  metric: (event: 'hit' | 'miss' | 'error') => void = () => undefined,
): Promise<PoolSelectionResult> {
  const key = poolCacheKey(input);
  const fullPool = hardFilterMeals(input.meals, input.profile);
  if (cache) {
    try {
      const raw = await cache.get(key);
      if (raw) {
        const stored = JSON.parse(raw) as PoolSelectionResult;
        const allowed = new Map(fullPool.map((meal) => [meal.id, meal]));
        const ids = stored.meals.map((meal) => meal.id);
        const complete = input.rules.slots.every((slot) => {
          const count = ids.filter((id) => allowed.get(id)?.category === slot).length;
          return (
            count >= Math.ceil(input.rules.days / input.rules.maximumMealRepeats) && count <= 40
          );
        });
        if (
          stored.status === 'READY' &&
          stored.poolVersion === String(input.menuVersion) &&
          stored.seed === input.seed &&
          complete &&
          new Set(ids).size === ids.length &&
          ids.every((id) => allowed.has(id))
        ) {
          metric('hit');
          // Restore fresh canonical meals, never cached nutritional/price/allergen values.
          return { ...stored, meals: ids.map((id) => allowed.get(id)!), fullPool };
        }
      }
    } catch {
      metric('error');
    }
  }
  metric('miss');
  let preferenceVector: number[] | undefined;
  if (cache) {
    try {
      preferenceVector = await getCachedPreferenceVector({
        cache,
        userId: input.userId,
        menuVersion: input.menuVersion,
        profile: input.profile,
        meals: fullPool,
      });
    } catch {
      metric('error');
    }
  }
  const result = selectMealPool(fullPool, input.profile, {
    seed: input.seed,
    poolVersion: input.menuVersion,
    rules: input.rules,
    preferenceVector,
  });
  if (cache && result.status === 'READY') {
    try {
      await cache.set(key, JSON.stringify(result), 'EX', 1800);
    } catch {
      metric('error');
    }
  }
  return result;
}
