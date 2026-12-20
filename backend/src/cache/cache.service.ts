import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import { CachePolicy, resolveCachePolicy } from './cache.policy';

/** Earliest point of an entry's TTL at which it is refreshed in the background. */
export const EARLY_REFRESH_RATIO = 0.8;

/**
 * Random spread added on top of EARLY_REFRESH_RATIO, as a fraction of the
 * TTL, so entries cached at the same moment don't all refresh together.
 */
export const EARLY_REFRESH_JITTER_RATIO = 0.1;

interface CacheEntry<T> {
  value: T;
  /** Soft expiry (epoch ms): still servable, but due for a refresh. */
  refreshAt: number;
}

/**
 * Thin wrapper around cache-manager's Cache that adds:
 *
 * 1. Per-namespace TTL policy (see cache.policy.ts) so callers don't need
 *    to invent and track their own TTL constants per feature.
 * 2. Single-flight stampede protection: concurrent `getOrSet` calls for the
 *    same key, while the value is cold, share one in-flight computation
 *    instead of each triggering its own recompute.
 * 3. Early refresh: once an entry passes its jittered soft TTL, the next read
 *    still gets the cached value while a single background recompute renews
 *    it, so hot keys normally never reach their hard expiry.
 *
 * Single-flight is in-process only (a plain `Map<string, Promise>`) — it
 * protects a single Node instance from a thundering herd on a cold key. It
 * does not coordinate across horizontally-scaled replicas, since the
 * underlying store here is cache-manager's in-memory backend, not Redis.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly policy: CachePolicy;

  constructor(
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    configService: ConfigService,
  ) {
    // Throws on an invalid TTL, which aborts application startup.
    this.policy = resolveCachePolicy(configService);
    this.logger.log(
      `Cache TTL policy (ms): ${JSON.stringify({
        default: this.policy.defaultTtlMs,
        ...this.policy.namespaceTtlMs,
      })}`,
    );
  }

  /**
   * Returns the cached value for `key` if present; otherwise computes it
   * via `loader`, caches the result under `namespace`'s TTL policy, and
   * returns it. Concurrent calls for the same key while the value is cold
   * share a single `loader` invocation, including its rejection.
   */
  async getOrSet<T>(
    namespace: string,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const cacheKey = `${namespace}:${key}`;
    const ttlMs = this.resolveTtl(namespace);

    const entry = await this.readEntry<T>(cacheKey);
    if (entry) {
      if (Date.now() >= entry.refreshAt) {
        this.refreshInBackground(cacheKey, ttlMs, loader);
      }
      return entry.value;
    }

    return this.singleFlight(cacheKey, async (isCurrent) => {
      // A previous flight may have landed between the miss above and here.
      const landed = await this.readEntry<T>(cacheKey);
      return landed
        ? landed.value
        : this.recompute(cacheKey, ttlMs, loader, isCurrent);
    });
  }

  /** Invalidates a single cached key within a namespace. */
  async invalidate(namespace: string, key: string): Promise<void> {
    const cacheKey = `${namespace}:${key}`;
    // Detach any running computation: it may have read pre-invalidation data,
    // so it must neither be joined by new callers nor written to the cache.
    this.inFlight.delete(cacheKey);
    await this.cacheManager.del(cacheKey);
  }

  private async readEntry<T>(
    cacheKey: string,
  ): Promise<CacheEntry<T> | undefined> {
    const entry = await this.cacheManager.get<CacheEntry<T>>(cacheKey);
    if (!entry || entry.value === undefined || entry.value === null) {
      return undefined;
    }
    return entry;
  }

  private refreshInBackground<T>(
    cacheKey: string,
    ttlMs: number,
    loader: () => Promise<T>,
  ): void {
    if (this.inFlight.has(cacheKey)) return;

    this.singleFlight(cacheKey, (isCurrent) =>
      this.recompute(cacheKey, ttlMs, loader, isCurrent),
    ).catch((error: unknown) => {
      // The cached value stays valid until its hard TTL; a later read retries.
      this.logger.warn(
        `Early refresh failed for ${cacheKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * Runs `task` unless one is already in flight for `cacheKey`, in which case
   * that one is shared. The key is released whether the task succeeds or
   * fails, so an error reaches every waiter and never blocks later calls.
   */
  private singleFlight<T>(
    cacheKey: string,
    task: (isCurrent: () => boolean) => Promise<T>,
  ): Promise<T> {
    const pending = this.inFlight.get(cacheKey);
    if (pending) {
      return pending as Promise<T>;
    }

    const isCurrent = () => this.inFlight.get(cacheKey) === computation;
    const computation: Promise<T> = task(isCurrent).finally(() => {
      if (isCurrent()) this.inFlight.delete(cacheKey);
    });

    this.inFlight.set(cacheKey, computation);
    return computation;
  }

  private async recompute<T>(
    cacheKey: string,
    ttlMs: number,
    loader: () => Promise<T>,
    isCurrent: () => boolean,
  ): Promise<T> {
    const value = await loader();
    if (isCurrent()) {
      const softTtlMs =
        ttlMs *
        (EARLY_REFRESH_RATIO + Math.random() * EARLY_REFRESH_JITTER_RATIO);
      const entry: CacheEntry<T> = {
        value,
        refreshAt: Date.now() + softTtlMs,
      };
      await this.cacheManager.set(cacheKey, entry, ttlMs);
    }
    return value;
  }

  private resolveTtl(namespace: string): number {
    return this.policy.namespaceTtlMs[namespace] ?? this.policy.defaultTtlMs;
  }
}
