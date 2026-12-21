import { ConfigService } from '@nestjs/config';

/** Key groups in their default warming order, hottest first. */
export const DEFAULT_CACHE_WARMING_PRIORITY = [
  'active-events',
  'trending-events',
  'popular-event-details',
  'leaderboard',
  'platform-statistics',
] as const;

export type CacheWarmingGroup = (typeof DEFAULT_CACHE_WARMING_PRIORITY)[number];

export const DEFAULT_CACHE_WARMING_CONCURRENCY = 4;

export interface CacheWarmingStrategy {
  enabled: boolean;
  /** Every key group exactly once, in warming order. */
  priority: CacheWarmingGroup[];
  /** Maximum number of keys loaded at the same time. */
  concurrency: number;
  ttlSeconds: number;
  activeEventsLimit: number;
  trendingEventsLimit: number;
  popularEventDetailsLimit: number;
  leaderboardTopN: number[];
  leaderboardSeasonIds: string[];
}

function numberFromConfig(
  configService: ConfigService,
  key: string,
  defaultValue: number,
): number {
  const value = Number(configService.get<string | number>(key));

  return Number.isFinite(value) && value > 0 ? value : defaultValue;
}

/**
 * Parses CACHE_WARMING_PRIORITY. Unknown names are ignored and omitted groups
 * are appended in their default order, so no group is ever skipped. Popular
 * event details are derived from the trending list and never precede it.
 */
function parsePriority(raw: string | undefined): CacheWarmingGroup[] {
  const configured = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name): name is CacheWarmingGroup =>
      (DEFAULT_CACHE_WARMING_PRIORITY as readonly string[]).includes(name),
    );
  const priority = [
    ...new Set([...configured, ...DEFAULT_CACHE_WARMING_PRIORITY]),
  ];

  const detailsIndex = priority.indexOf('popular-event-details');
  const trendingIndex = priority.indexOf('trending-events');
  if (detailsIndex < trendingIndex) {
    priority.splice(trendingIndex + 1, 0, 'popular-event-details');
    priority.splice(detailsIndex, 1);
  }

  return priority;
}

export function getCacheWarmingStrategy(
  configService: ConfigService,
): CacheWarmingStrategy {
  const rawTopN = configService.get<string>(
    'CACHE_WARMING_LEADERBOARD_TOP_N',
    '10,20',
  );
  const leaderboardTopN = rawTopN
    .split(',')
    .map((v) => parseInt(v.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0);

  const rawSeasons = configService.get<string>(
    'CACHE_WARMING_LEADERBOARD_SEASON_IDS',
    '',
  );
  const leaderboardSeasonIds = rawSeasons
    ? rawSeasons
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    enabled: configService.get<string>('CACHE_WARMING_ENABLED') !== 'false',
    priority: parsePriority(
      configService.get<string>('CACHE_WARMING_PRIORITY'),
    ),
    concurrency: Math.max(
      1,
      Math.floor(
        numberFromConfig(
          configService,
          'CACHE_WARMING_CONCURRENCY',
          DEFAULT_CACHE_WARMING_CONCURRENCY,
        ),
      ),
    ),
    ttlSeconds: numberFromConfig(
      configService,
      'CACHE_WARMING_TTL_SECONDS',
      600,
    ),
    activeEventsLimit: numberFromConfig(
      configService,
      'CACHE_WARMING_ACTIVE_EVENTS_LIMIT',
      20,
    ),
    trendingEventsLimit: numberFromConfig(
      configService,
      'CACHE_WARMING_TRENDING_EVENTS_LIMIT',
      20,
    ),
    popularEventDetailsLimit: numberFromConfig(
      configService,
      'CACHE_WARMING_POPULAR_EVENT_DETAILS_LIMIT',
      5,
    ),
    leaderboardTopN: leaderboardTopN.length > 0 ? leaderboardTopN : [10, 20],
    leaderboardSeasonIds,
  };
}
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  DEFAULT_CACHE_WARMING_CONCURRENCY,
  DEFAULT_CACHE_WARMING_PRIORITY,
  getCacheWarmingStrategy,
  CacheWarmingStrategy,
} from './cache-warming.config';

describe('cache-warming.config', () => {
  let configService: ConfigService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
          },
        },
      ],
    }).compile();

    configService = module.get(ConfigService);
  });

  describe('getCacheWarmingStrategy', () => {
    it('should be defined', () => {
      expect(getCacheWarmingStrategy).toBeDefined();
    });

    it('should return a valid CacheWarmingStrategy object', () => {
      jest.spyOn(configService, 'get').mockReturnValue(undefined);

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy).toBeDefined();
      expect(strategy.enabled).toBeDefined();
      expect(strategy.ttlSeconds).toBeDefined();
      expect(strategy.activeEventsLimit).toBeDefined();
      expect(strategy.trendingEventsLimit).toBeDefined();
      expect(strategy.popularEventDetailsLimit).toBeDefined();
      expect(strategy.leaderboardTopN).toBeDefined();
      expect(strategy.leaderboardSeasonIds).toBeDefined();
    });

    it('should use default values when config is not provided', () => {
      jest.spyOn(configService, 'get').mockReturnValue(undefined);

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.enabled).toBe(true);
      expect(strategy.ttlSeconds).toBe(600);
      expect(strategy.activeEventsLimit).toBe(20);
      expect(strategy.trendingEventsLimit).toBe(20);
      expect(strategy.popularEventDetailsLimit).toBe(5);
      expect(strategy.leaderboardTopN).toEqual([10, 20]);
    });

    it('should respect CACHE_WARMING_ENABLED config', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_ENABLED') return 'false';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.enabled).toBe(false);
    });

    it('should enable cache warming when CACHE_WARMING_ENABLED is not "false"', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_ENABLED') return 'true';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.enabled).toBe(true);
    });

    it('should parse CACHE_WARMING_TTL_SECONDS correctly', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_TTL_SECONDS') return '1200';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.ttlSeconds).toBe(1200);
    });

    it('should use default TTL when value is invalid', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_TTL_SECONDS') return 'invalid';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.ttlSeconds).toBe(600);
    });

    it('should parse CACHE_WARMING_ACTIVE_EVENTS_LIMIT', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_ACTIVE_EVENTS_LIMIT') return '50';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.activeEventsLimit).toBe(50);
    });

    it('should parse CACHE_WARMING_TRENDING_EVENTS_LIMIT', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_TRENDING_EVENTS_LIMIT') return '30';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.trendingEventsLimit).toBe(30);
    });

    it('should parse CACHE_WARMING_POPULAR_EVENT_DETAILS_LIMIT', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_POPULAR_EVENT_DETAILS_LIMIT') return '10';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.popularEventDetailsLimit).toBe(10);
    });

    it('should parse CACHE_WARMING_LEADERBOARD_TOP_N as comma-separated values', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_LEADERBOARD_TOP_N') return '5,10,15';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardTopN).toEqual([5, 10, 15]);
    });

    it('should use defaults for leaderboard top N when not specified', () => {
      jest.spyOn(configService, 'get').mockReturnValue(undefined);

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardTopN).toEqual([10, 20]);
    });

    it('should filter invalid values from leaderboard top N', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_LEADERBOARD_TOP_N') return '5,invalid,15';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardTopN).toEqual([5, 15]);
    });

    it('should parse CACHE_WARMING_LEADERBOARD_SEASON_IDS as comma-separated values', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_LEADERBOARD_SEASON_IDS')
          return 'season1,season2';
        if (key === 'CACHE_WARMING_LEADERBOARD_TOP_N') return '10,20';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardSeasonIds).toEqual(['season1', 'season2']);
    });

    it('should have empty leaderboard season IDs when not specified', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_LEADERBOARD_SEASON_IDS') return '';
        if (key === 'CACHE_WARMING_LEADERBOARD_TOP_N') return '10,20';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardSeasonIds).toEqual([]);
    });

    it('should trim whitespace from season IDs', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        if (key === 'CACHE_WARMING_LEADERBOARD_SEASON_IDS')
          return '  season1 , season2  ';
        if (key === 'CACHE_WARMING_LEADERBOARD_TOP_N') return '10,20';
        return undefined;
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.leaderboardSeasonIds).toEqual(['season1', 'season2']);
    });

    it('should handle all positive numeric limits', () => {
      jest.spyOn(configService, 'get').mockImplementation((key: string) => {
        const config: Record<string, string> = {
          CACHE_WARMING_ACTIVE_EVENTS_LIMIT: '100',
          CACHE_WARMING_TRENDING_EVENTS_LIMIT: '100',
          CACHE_WARMING_POPULAR_EVENT_DETAILS_LIMIT: '50',
          CACHE_WARMING_TTL_SECONDS: '3600',
        };
        return config[key];
      });

      const strategy = getCacheWarmingStrategy(configService);

      expect(strategy.activeEventsLimit).toBe(100);
      expect(strategy.trendingEventsLimit).toBe(100);
      expect(strategy.popularEventDetailsLimit).toBe(50);
      expect(strategy.ttlSeconds).toBe(3600);
    });

    it('should return strategy with all required properties', () => {
      jest.spyOn(configService, 'get').mockReturnValue(undefined);

      const strategy = getCacheWarmingStrategy(configService);

      const keys: (keyof CacheWarmingStrategy)[] = [
        'enabled',
        'ttlSeconds',
        'activeEventsLimit',
        'trendingEventsLimit',
        'popularEventDetailsLimit',
        'leaderboardTopN',
        'leaderboardSeasonIds',
      ];

      keys.forEach((key) => {
        expect(strategy).toHaveProperty(key);
      });
    });

    describe('priority and concurrency', () => {
      const strategyFor = (config: Record<string, string>) => {
        jest
          .spyOn(configService, 'get')
          .mockImplementation(
            (key: string) =>
              ({
                CACHE_WARMING_LEADERBOARD_TOP_N: '10,20',
                CACHE_WARMING_LEADERBOARD_SEASON_IDS: '',
                ...config,
              })[key],
          );
        return getCacheWarmingStrategy(configService);
      };

      it('defaults to the documented order and concurrency', () => {
        const strategy = strategyFor({});

        expect(strategy.priority).toEqual(DEFAULT_CACHE_WARMING_PRIORITY);
        expect(strategy.concurrency).toBe(DEFAULT_CACHE_WARMING_CONCURRENCY);
      });

      it('puts configured groups first and ignores unknown names', () => {
        const { priority } = strategyFor({
          CACHE_WARMING_PRIORITY: 'leaderboard, unknown, platform-statistics',
        });

        expect(priority).toEqual([
          'leaderboard',
          'platform-statistics',
          'active-events',
          'trending-events',
          'popular-event-details',
        ]);
      });

      it('never orders popular event details before the trending list', () => {
        const { priority } = strategyFor({
          CACHE_WARMING_PRIORITY: 'popular-event-details,leaderboard',
        });

        expect(priority).toEqual([
          'leaderboard',
          'active-events',
          'trending-events',
          'popular-event-details',
          'platform-statistics',
        ]);
      });

      it('never allows a concurrency below 1', () => {
        expect(
          strategyFor({ CACHE_WARMING_CONCURRENCY: '0.5' }).concurrency,
        ).toBe(1);
      });
    });
  });
});
