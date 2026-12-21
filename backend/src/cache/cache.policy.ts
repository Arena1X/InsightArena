import { ConfigService } from '@nestjs/config';

/**
 * Documented default TTLs per resource type (cache namespace), used by
 * CacheService.getOrSet. Add an entry here when a new namespace needs a TTL
 * other than DEFAULT_TTL_MS — keeps TTL tuning in one place instead of
 * scattered magic numbers per service.
 *
 * Every entry can be overridden without a redeploy through the environment
 * variable named by `cacheTtlEnvKey`, e.g. `analytics:category` is read from
 * CACHE_TTL_ANALYTICS_CATEGORY_MS.
 */
export const CACHE_NAMESPACE_TTL_MS: Record<string, number> = {
  'analytics:category': 5 * 60 * 1000, // 5 minutes
  'analytics:retention': 15 * 60 * 1000, // 15 minutes — expensive full-table scan
  'analytics:platform-stats': 5 * 60 * 1000, // 5 minutes
  'analytics:market': 30 * 1000, // 30 seconds — pool size/participants shift with live prediction activity
  'analytics:market-history': 60 * 1000, // 1 minute — keyed by date range, so entries don't get reused as often
  'analytics:user-trends': 60 * 1000, // 1 minute
  'analytics:dashboard': 30 * 1000, // 30 seconds — personalized (rank/streak), kept fresh
  'public:markets': 60 * 1000, // 1 minute — public markets read with stampede protection
};

/** Default for namespaces without an entry above. Override: CACHE_TTL_DEFAULT_MS. */
export const DEFAULT_TTL_MS = 60 * 1000; // 1 minute

export const DEFAULT_TTL_ENV_KEY = 'CACHE_TTL_DEFAULT_MS';

export interface CachePolicy {
  /** TTL for namespaces that are not listed in `namespaceTtlMs`. */
  defaultTtlMs: number;
  namespaceTtlMs: Record<string, number>;
}

/** Environment variable that overrides the TTL of `namespace`. */
export function cacheTtlEnvKey(namespace: string): string {
  return `CACHE_TTL_${namespace.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_MS`;
}

/**
 * Builds the effective policy from configuration, falling back to the
 * documented defaults for unset or blank variables. Throws, listing every
 * offending variable, when a configured TTL is not a positive integer.
 */
export function resolveCachePolicy(configService: ConfigService): CachePolicy {
  const errors: string[] = [];

  const readTtl = (key: string, fallback: number): number => {
    const raw = String(configService.get<string | number>(key) ?? '').trim();
    if (raw === '') return fallback;

    const ttlMs = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      errors.push(
        `${key}: must be a positive integer number of milliseconds (got "${raw}")`,
      );
      return fallback;
    }
    return ttlMs;
  };

  const policy: CachePolicy = {
    defaultTtlMs: readTtl(DEFAULT_TTL_ENV_KEY, DEFAULT_TTL_MS),
    namespaceTtlMs: Object.fromEntries(
      Object.entries(CACHE_NAMESPACE_TTL_MS).map(([namespace, fallback]) => [
        namespace,
        readTtl(cacheTtlEnvKey(namespace), fallback),
      ]),
    ),
  };

  if (errors.length > 0) {
    throw new Error(`Invalid cache TTL configuration:\n${errors.join('\n')}`);
  }

  return policy;
}
