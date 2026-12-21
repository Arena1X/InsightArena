import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsService } from '../analytics/analytics.service';
import { MarketStatus } from '../markets/dto/list-markets.dto';
import { MarketsService } from '../markets/markets.service';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import { CACHE_WARMING_KEYS } from './cache-warming.keys';
import { CacheWarmingService } from './warming.service';

describe('CacheWarmingService', () => {
  let service: CacheWarmingService;
  let cacheManager: { set: jest.Mock };
  let marketsService: {
    findAllFiltered: jest.Mock;
    getTrendingMarkets: jest.Mock;
    findByIdOrOnChainId: jest.Mock;
  };
  let analyticsService: { getCategoryAnalytics: jest.Mock };
  let leaderboardService: { getTopN: jest.Mock };

  async function buildService(
    overrides: Record<string, string>,
  ): Promise<CacheWarmingService> {
    const config = { ...baseConfig, ...overrides };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CacheWarmingService,
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: MarketsService, useValue: marketsService },
        { provide: AnalyticsService, useValue: analyticsService },
        { provide: LeaderboardService, useValue: leaderboardService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn((key: string) => config[key]) },
        },
      ],
    }).compile();

    return module.get(CacheWarmingService);
  }

  const baseConfig: Record<string, string> = {
    CACHE_WARMING_TTL_SECONDS: '300',
    CACHE_WARMING_ACTIVE_EVENTS_LIMIT: '10',
    CACHE_WARMING_TRENDING_EVENTS_LIMIT: '8',
    CACHE_WARMING_POPULAR_EVENT_DETAILS_LIMIT: '2',
    CACHE_WARMING_LEADERBOARD_TOP_N: '10,20',
    CACHE_WARMING_LEADERBOARD_SEASON_IDS: '',
  };

  beforeEach(async () => {
    cacheManager = { set: jest.fn().mockResolvedValue(undefined) };
    marketsService = {
      findAllFiltered: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      getTrendingMarkets: jest.fn().mockResolvedValue({
        data: [{ id: 'popular-1' }, { id: 'popular-2' }],
        total: 2,
      }),
      findByIdOrOnChainId: jest
        .fn()
        .mockImplementation((id: string) => Promise.resolve({ id })),
    };
    analyticsService = {
      getCategoryAnalytics: jest.fn().mockResolvedValue({ categories: [] }),
    };
    leaderboardService = {
      getTopN: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CacheWarmingService,
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: MarketsService, useValue: marketsService },
        { provide: AnalyticsService, useValue: analyticsService },
        { provide: LeaderboardService, useValue: leaderboardService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => baseConfig[key]),
          },
        },
      ],
    }).compile();

    service = module.get(CacheWarmingService);
  });

  it('warms active events, trending events, platform statistics, popular details, and leaderboard', async () => {
    const result = await service.warmFrequentlyAccessedData();

    expect(marketsService.findAllFiltered).toHaveBeenCalledWith({
      page: 1,
      limit: 10,
      status: MarketStatus.Open,
      is_public: true,
    });
    expect(marketsService.getTrendingMarkets).toHaveBeenCalledWith({
      page: 1,
      limit: 8,
    });
    expect(analyticsService.getCategoryAnalytics).toHaveBeenCalled();
    expect(marketsService.findByIdOrOnChainId).toHaveBeenCalledWith(
      'popular-1',
    );
    expect(marketsService.findByIdOrOnChainId).toHaveBeenCalledWith(
      'popular-2',
    );
    // Leaderboard top-N slices
    expect(leaderboardService.getTopN).toHaveBeenCalledWith(10, undefined);
    expect(leaderboardService.getTopN).toHaveBeenCalledWith(20, undefined);
    expect(cacheManager.set).toHaveBeenCalledWith(
      CACHE_WARMING_KEYS.activeEvents,
      { data: [], total: 0 },
      300000,
    );
    expect(cacheManager.set).toHaveBeenCalledWith(
      CACHE_WARMING_KEYS.leaderboardTopN(10, null),
      [],
      300000,
    );
    expect(result.failed).toEqual([]);
    expect(result.warmed).toEqual(
      expect.arrayContaining([
        CACHE_WARMING_KEYS.activeEvents,
        CACHE_WARMING_KEYS.trendingEvents,
        CACHE_WARMING_KEYS.platformStatistics,
        CACHE_WARMING_KEYS.popularEventDetail('popular-1'),
        CACHE_WARMING_KEYS.popularEventDetail('popular-2'),
        CACHE_WARMING_KEYS.leaderboardTopN(10, null),
        CACHE_WARMING_KEYS.leaderboardTopN(20, null),
      ]),
    );
  });

  it('continues warming other keys when one loader fails', async () => {
    marketsService.findAllFiltered.mockRejectedValueOnce(new Error('db down'));

    const result = await service.warmFrequentlyAccessedData();

    expect(result.failed).toEqual([
      { key: CACHE_WARMING_KEYS.activeEvents, reason: 'db down' },
    ]);
    expect(result.warmed).toContain(CACHE_WARMING_KEYS.trendingEvents);
    expect(result.warmed).toContain(CACHE_WARMING_KEYS.platformStatistics);
  });

  it('continues running remaining sub-warmers when a sub-warmer throws', async () => {
    marketsService.getTrendingMarkets.mockRejectedValueOnce(
      new Error('trending db down'),
    );

    const result = await service.warmFrequentlyAccessedData();

    // The failing sub-warmer is identifiable in the result, not swallowed.
    expect(result.failed).toEqual(
      expect.arrayContaining([
        { key: CACHE_WARMING_KEYS.trendingEvents, reason: 'trending db down' },
      ]),
    );
    // Remaining sub-warmers still ran despite the thrown error.
    expect(result.warmed).toContain(CACHE_WARMING_KEYS.activeEvents);
    expect(result.warmed).toContain(CACHE_WARMING_KEYS.platformStatistics);
    // Popular event details are derived from trending results, so none are warmed.
    expect(result.warmed).not.toContain(
      CACHE_WARMING_KEYS.popularEventDetail('popular-1'),
    );
    expect(result.warmed).toContain(CACHE_WARMING_KEYS.leaderboardTopN(10, null));
  });

  it('reports no failures when all sub-warmers succeed', async () => {
    const result = await service.warmFrequentlyAccessedData();

    expect(result.failed).toEqual([]);
    expect(result.warmed.length).toBeGreaterThan(0);
  });

  it('does not overlap warm cycles; a call during a running cycle is skipped', async () => {
    let releaseFirstCycle: () => void = () => undefined;
    marketsService.findAllFiltered.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirstCycle = () => resolve({ data: [], total: 0 });
        }),
    );

    const first = service.warmFrequentlyAccessedData();
    const overlapping = await service.warmFrequentlyAccessedData();

    expect(overlapping).toEqual({ warmed: [], failed: [] });
    // Only the first cycle ran its loaders.
    expect(marketsService.findAllFiltered).toHaveBeenCalledTimes(1);

    releaseFirstCycle();
    const firstResult = await first;
    expect(firstResult.failed).toEqual([]);

    // Lock is released once the running cycle finishes.
    const next = await service.warmFrequentlyAccessedData();
    expect(next.warmed.length).toBeGreaterThan(0);
  });

  it('skips warming when disabled by config', async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CacheWarmingService,
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: MarketsService, useValue: marketsService },
        { provide: AnalyticsService, useValue: analyticsService },
        { provide: LeaderboardService, useValue: leaderboardService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'false') },
        },
      ],
    }).compile();

    const disabledService = module.get(CacheWarmingService);
    const result = await disabledService.warmFrequentlyAccessedData();

    expect(result).toEqual({ warmed: [], failed: [] });
    expect(cacheManager.set).not.toHaveBeenCalled();
  });

  it('warms high-priority keys before low-priority ones', async () => {
    const result = await service.warmFrequentlyAccessedData();

    expect(result.warmed).toEqual([
      CACHE_WARMING_KEYS.activeEvents,
      CACHE_WARMING_KEYS.trendingEvents,
      CACHE_WARMING_KEYS.popularEventDetail('popular-1'),
      CACHE_WARMING_KEYS.popularEventDetail('popular-2'),
      CACHE_WARMING_KEYS.leaderboardTopN(10, null),
      CACHE_WARMING_KEYS.leaderboardTopN(20, null),
      CACHE_WARMING_KEYS.platformStatistics,
    ]);
  });

  it('follows the configured priority and finishes a group before the next', async () => {
    const reordered = await buildService({
      CACHE_WARMING_PRIORITY: 'leaderboard,platform-statistics',
    });
    let releaseLeaderboard: () => void = () => undefined;
    leaderboardService.getTopN.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseLeaderboard = () => resolve([]);
        }),
    );

    const cycle = reordered.warmFrequentlyAccessedData();
    await new Promise((resolve) => setImmediate(resolve));
    expect(leaderboardService.getTopN).toHaveBeenCalled();
    expect(analyticsService.getCategoryAnalytics).not.toHaveBeenCalled();

    releaseLeaderboard();
    await cycle;

    expect(
      reordered.getLastWarmMetrics()?.batches.map((batch) => batch.group),
    ).toEqual([
      'leaderboard',
      'platform-statistics',
      'active-events',
      'trending-events',
      'popular-event-details',
    ]);
  });

  it('keeps concurrent loads within the configured bound', async () => {
    const bounded = await buildService({
      CACHE_WARMING_CONCURRENCY: '2',
      CACHE_WARMING_LEADERBOARD_TOP_N: '1,2,3,4,5,6',
    });
    let active = 0;
    let maxActive = 0;
    leaderboardService.getTopN.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return [];
    });

    // A direct leaderboard refresh shares the bound with the warm cycle.
    await Promise.all([
      bounded.warmFrequentlyAccessedData(),
      bounded.warmLeaderboard({ warmed: [], failed: [] }),
    ]);

    expect(leaderboardService.getTopN).toHaveBeenCalledTimes(12);
    expect(maxActive).toBe(2);
  });

  it('records the duration and outcome of each batch', async () => {
    expect(service.getLastWarmMetrics()).toBeNull();
    analyticsService.getCategoryAnalytics.mockRejectedValueOnce(
      new Error('db down'),
    );

    const result = await service.warmFrequentlyAccessedData();
    const metrics = service.getLastWarmMetrics();

    expect(metrics).toEqual({
      ...result,
      duration_ms: expect.any(Number),
      batches: [
        ['active-events', 1, 0],
        ['trending-events', 1, 0],
        ['popular-event-details', 2, 0],
        ['leaderboard', 2, 0],
        ['platform-statistics', 0, 1],
      ].map(([group, warmed, failed]) => ({
        group,
        warmed,
        failed,
        duration_ms: expect.any(Number),
      })),
    });
  });
});
