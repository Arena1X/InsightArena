export const CACHE_WARMING_KEYS = {
  activeEvents: 'cache-warming:active-events',
  trendingEvents: 'cache-warming:trending-events',
  platformStatistics: 'cache-warming:platform-statistics',
  popularEventDetail: (eventId: string) =>
    `cache-warming:popular-event:${eventId}`,
  leaderboardCursor: (seasonId: string | null, page: number) =>
    `leaderboard:cursor:${seasonId ?? 'all'}:page:${page}`,
  leaderboardCursorPattern: (seasonId: string | null) =>
    `leaderboard:cursor:${seasonId ?? 'all'}:page:*`,
  leaderboardTopN: (n: number, seasonId: string | null) =>
    `leaderboard:top:${n}:${seasonId ?? 'all'}`,
  coachInsights: (userId: string, weekId: string) =>
    `leaderboard:coach:${userId}:${weekId}`,
} as const;
vimport { Logger } from '@nestjs/common';
import { CacheService } from './cache.service';
import { CACHE_NAMESPACE_TTL_MS, DEFAULT_TTL_MS } from './cache.policy';

describe('CacheService', () => {
  let service: CacheService;
  let store: Map<string, unknown>;
  let cacheManager: { get: jest.Mock; set: jest.Mock; del: jest.Mock };

  const createService = (config: Record<string, unknown> = {}) =>
    new CacheService(
      cacheManager as never,
      { get: (key: string) => config[key] } as never,
    );
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    store = new Map();
    cacheManager = {
      get: jest.fn((key: string) => Promise.resolve(store.get(key))),
      set: jest.fn((key: string, value: unknown) => {
        store.set(key, value);
        return Promise.resolve();
      }),
      del: jest.fn((key: string) => {
        store.delete(key);
        return Promise.resolve();
      }),
    };
    service = createService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('computes and caches on a cold key', async () => {
    const loader = jest.fn().mockResolvedValue('value-1');

    const result = await service.getOrSet('ns', 'key', loader);

    expect(result).toBe('value-1');
    expect(loader).toHaveBeenCalledTimes(1);
    expect(cacheManager.set).toHaveBeenCalledWith(
      'ns:key',
      expect.objectContaining({ value: 'value-1' }),
      expect.any(Number),
    );
  });

  it('serves from cache without invoking the loader on a warm key', async () => {
    const loader = jest.fn().mockResolvedValue('value-1');

    await service.getOrSet('ns', 'key', loader);
    const second = await service.getOrSet('ns', 'key', loader);

    expect(second).toBe('value-1');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('single-flight: concurrent misses for the same key recompute exactly once', async () => {
    let resolveLoader: (value: string) => void;
    const loader = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoader = resolve;
        }),
    );

    const call1 = service.getOrSet('ns', 'key', loader);
    const call2 = service.getOrSet('ns', 'key', loader);
    const call3 = service.getOrSet('ns', 'key', loader);

    // Let the microtask queue drain so all three calls reach the
    // single-flight check before the loader resolves.
    await flush();

    // All three calls started before the loader resolved.
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader!('computed-once');
    const [r1, r2, r3] = await Promise.all([call1, call2, call3]);

    expect(r1).toBe('computed-once');
    expect(r2).toBe('computed-once');
    expect(r3).toBe('computed-once');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('allows a fresh recompute after the in-flight computation settles and the entry is invalidated', async () => {
    const loader = jest
      .fn()
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second');

    await service.getOrSet('ns', 'key', loader);
    await service.invalidate('ns', 'key');
    const result = await service.getOrSet('ns', 'key', loader);

    expect(result).toBe('second');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('uses the configured namespace TTL when calling cacheManager.set', async () => {
    const loader = jest.fn().mockResolvedValue('v');

    await service.getOrSet('analytics:category', 'all', loader);

    expect(cacheManager.set).toHaveBeenCalledWith(
      'analytics:category:all',
      expect.objectContaining({ value: 'v' }),
      CACHE_NAMESPACE_TTL_MS['analytics:category'],
    );
  });

  it('falls back to the default TTL for an unconfigured namespace', async () => {
    const loader = jest.fn().mockResolvedValue('v');

    await service.getOrSet('some:unlisted:namespace', 'key', loader);

    expect(cacheManager.set).toHaveBeenCalledWith(
      'some:unlisted:namespace:key',
      expect.objectContaining({ value: 'v' }),
      DEFAULT_TTL_MS,
    );
  });

  it('invalidate removes the cached entry so the next call recomputes', async () => {
    const loader = jest
      .fn()
      .mockResolvedValueOnce('a')
      .mockResolvedValueOnce('b');

    await service.getOrSet('ns', 'key', loader);
    await service.invalidate('ns', 'key');
    const result = await service.getOrSet('ns', 'key', loader);

    expect(result).toBe('b');
    expect(cacheManager.del).toHaveBeenCalledWith('ns:key');
  });

  it('uses the TTL configured through the environment', async () => {
    service = createService({ CACHE_TTL_PUBLIC_MARKETS_MS: '1234' });

    await service.getOrSet('public:markets', 'key', () =>
      Promise.resolve('v'),
    );

    expect(cacheManager.set).toHaveBeenCalledWith(
      'public:markets:key',
      expect.objectContaining({ value: 'v' }),
      1234,
    );
  });

  it('fails fast at construction when a configured TTL is invalid', () => {
    expect(() =>
      createService({ CACHE_TTL_PUBLIC_MARKETS_MS: 'soon' }),
    ).toThrow(/CACHE_TTL_PUBLIC_MARKETS_MS/);
  });

  it('logs the resolved policy at startup', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();

    createService({ CACHE_TTL_PUBLIC_MARKETS_MS: '1234' });

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('"public:markets":1234'),
    );
  });

  it('propagates a recompute error to all waiters and recovers afterwards', async () => {
    let rejectLoader: (error: Error) => void;
    const loader = jest.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectLoader = reject;
        }),
    );

    const calls = [1, 2, 3].map(() => service.getOrSet('ns', 'key', loader));
    const settled = Promise.allSettled(calls);
    await flush();
    rejectLoader!(new Error('db down'));

    for (const result of await settled) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({ message: 'db down' }),
      });
    }
    expect(loader).toHaveBeenCalledTimes(1);
    expect(cacheManager.set).not.toHaveBeenCalled();

    await expect(
      service.getOrSet('ns', 'key', () => Promise.resolve('recovered')),
    ).resolves.toBe('recovered');
  });

  it('releases the key when the loader throws synchronously', async () => {
    await expect(
      service.getOrSet('ns', 'key', () => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');

    await expect(
      service.getOrSet('ns', 'key', () => Promise.resolve('recovered')),
    ).resolves.toBe('recovered');
  });

  describe('early refresh', () => {
    const start = 1_000_000;
    let now: jest.SpyInstance;

    beforeEach(() => {
      now = jest.spyOn(Date, 'now').mockReturnValue(start);
      jest.spyOn(Math, 'random').mockReturnValue(0);
    });

    it('serves the cached value while refreshing exactly once in the background', async () => {
      await service.getOrSet('ns', 'key', () => Promise.resolve('old'));
      now.mockReturnValue(start + DEFAULT_TTL_MS * 0.85);

      let resolveLoader: (value: string) => void;
      const loader = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveLoader = resolve;
          }),
      );
      const values = await Promise.all(
        [1, 2, 3].map(() => service.getOrSet('ns', 'key', loader)),
      );

      expect(values).toEqual(['old', 'old', 'old']);
      expect(loader).toHaveBeenCalledTimes(1);

      resolveLoader!('new');
      await flush();

      await expect(service.getOrSet('ns', 'key', loader)).resolves.toBe('new');
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('does not refresh before the soft TTL', async () => {
      await service.getOrSet('ns', 'key', () => Promise.resolve('old'));
      now.mockReturnValue(start + DEFAULT_TTL_MS * 0.75);

      const loader = jest.fn().mockResolvedValue('new');
      await service.getOrSet('ns', 'key', loader);

      expect(loader).not.toHaveBeenCalled();
    });

    it('keeps serving the cached value when the refresh fails', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await service.getOrSet('ns', 'key', () => Promise.resolve('old'));
      now.mockReturnValue(start + DEFAULT_TTL_MS * 0.85);

      const loader = jest.fn().mockRejectedValue(new Error('db down'));
      await expect(service.getOrSet('ns', 'key', loader)).resolves.toBe('old');
      await flush();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
      await expect(service.getOrSet('ns', 'key', loader)).resolves.toBe('old');
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
    });
  });

  it('does not cache a value whose computation was invalidated midway', async () => {
    let resolveLoader: (value: string) => void;
    const stale = service.getOrSet(
      'ns',
      'key',
      () =>
        new Promise<string>((resolve) => {
          resolveLoader = resolve;
        }),
    );
    await flush();

    await service.invalidate('ns', 'key');
    resolveLoader!('stale');
    await stale;

    await expect(
      service.getOrSet('ns', 'key', () => Promise.resolve('fresh')),
    ).resolves.toBe('fresh');
  });
});
