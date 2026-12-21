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
