import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { Cache } from 'cache-manager';
import { AnalyticsService } from '../analytics/analytics.service';
import { MarketStatus } from '../markets/dto/list-markets.dto';
import { MarketsService } from '../markets/markets.service';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import {
  CacheWarmingGroup,
  CacheWarmingStrategy,
  getCacheWarmingStrategy,
} from './cache-warming.config';
import { CACHE_WARMING_KEYS } from './cache-warming.keys';

/** Outcome of warming one priority group. */
export interface WarmBatchMetrics {
  group: CacheWarmingGroup;
  warmed: number;
  failed: number;
  duration_ms: number;
}

export interface WarmMetrics {
  warmed: string[];
  failed: Array<{ key: string; reason: string }>;
  /** One entry per priority group, in the order they were warmed. */
  batches: WarmBatchMetrics[];
  duration_ms: number;
}

type CacheWarmResult = Pick<WarmMetrics, 'warmed' | 'failed'>;

@Injectable()
export class CacheWarmingService {
  private readonly logger = new Logger(CacheWarmingService.name);
  private readonly strategy: CacheWarmingStrategy;
  private isWarming = false;
  private lastMetrics: WarmMetrics | null = null;
  private activeLoads = 0;
  private readonly waitingLoads: Array<() => void> = [];

  constructor(
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly marketsService: MarketsService,
    private readonly analyticsService: AnalyticsService,
    private readonly leaderboardService: LeaderboardService,
    configService: ConfigService,
  ) {
    this.strategy = getCacheWarmingStrategy(configService);
  }

  /** Metrics of the last completed warm cycle, or null before the first one. */
  getLastWarmMetrics(): WarmMetrics | null {
    return this.lastMetrics;
  }

  @Cron('0 */10 * * * *')
  async warmFrequentlyAccessedData(): Promise<CacheWarmResult> {
    if (this.isWarming) {
      this.logger.warn('Cache warming skipped: previous cycle still running');
      return { warmed: [], failed: [] };
    }

    this.isWarming = true;
    try {
      return await this.runWarmCycle();
    } finally {
      this.isWarming = false;
    }
  }

  private async runWarmCycle(): Promise<CacheWarmResult> {
    if (!this.strategy.enabled) {
      this.logger.debug('Cache warming skipped because it is disabled');
      return { warmed: [], failed: [] };
    }

    const start = Date.now();
    this.logger.log('Cache warming started');
    const result: CacheWarmResult = { warmed: [], failed: [] };

    const batches: WarmBatchMetrics[] = [];

    // Popular event details are derived from the trending list, which the
    // strategy guarantees to be warmed first.
    let trendingEvents: Array<{ id: string }> = [];
    const warmers: Record<CacheWarmingGroup, () => Promise<unknown>> = {
      'active-events': () => this.warmActiveEvents(result),
      'trending-events': async () => {
        trendingEvents = (await this.warmTrendingEvents(result))?.data ?? [];
      },
      'popular-event-details': () =>
        this.warmPopularEventDetails(result, trendingEvents),
      leaderboard: () => this.warmLeaderboard(result),
      'platform-statistics': () => this.warmPlatformStatistics(result),
    };

    // One group at a time, so hot keys are never queued behind colder ones.
    for (const group of this.strategy.priority) {
      batches.push(await this.warmBatch(group, warmers[group], result));
    }

    const duration_ms = Date.now() - start;
    this.lastMetrics = { ...result, batches, duration_ms };
    this.logger.log(
      `Cache warming finished: warmed=${result.warmed.length}, failed=${result.failed.length}, duration=${duration_ms}ms`,
    );

    return result;
  }

  /** Warms one priority group and records how long it took. */
  private async warmBatch(
    group: CacheWarmingGroup,
    task: () => Promise<unknown>,
    result: CacheWarmResult,
  ): Promise<WarmBatchMetrics> {
    const start = Date.now();
    const warmedBefore = result.warmed.length;
    const failedBefore = result.failed.length;

    await this.runSubWarmer(group, task);

    const metrics: WarmBatchMetrics = {
      group,
      warmed: result.warmed.length - warmedBefore,
      failed: result.failed.length - failedBefore,
      duration_ms: Date.now() - start,
    };
    this.logger.log(
      `Cache warming batch ${group}: warmed=${metrics.warmed}, failed=${metrics.failed}, duration=${metrics.duration_ms}ms`,
    );
    return metrics;
  }

  /**
   * Runs a single sub-warming task in isolation so that a thrown error from
   * one task cannot abort the remaining sub-warming tasks. The failing
   * sub-warmer is recorded in the job result and logged by name.
   */
  private async runSubWarmer<T>(
    name: string,
    task: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await task();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Cache warming sub-warmer ${name} failed: ${reason}`);
      return null;
    }
  }

  /** Warm leaderboard top-N slices for all configured seasons. */
  async warmLeaderboard(result: CacheWarmResult): Promise<void> {
    const seasonIds: Array<string | undefined> = [
      undefined,
      ...this.strategy.leaderboardSeasonIds,
    ];

    await Promise.all(
      this.strategy.leaderboardTopN.flatMap((n) =>
        seasonIds.map((seasonId) =>
          this.captureWarmOperation(
            CACHE_WARMING_KEYS.leaderboardTopN(n, seasonId ?? null),
            () => this.leaderboardService.getTopN(n, seasonId),
            result,
          ),
        ),
      ),
    );
  }

  private async warmActiveEvents(
    result: CacheWarmResult,
  ): Promise<Awaited<ReturnType<MarketsService['findAllFiltered']>> | null> {
    return this.captureWarmOperation(
      CACHE_WARMING_KEYS.activeEvents,
      async () =>
        this.marketsService.findAllFiltered({
          page: 1,
          limit: this.strategy.activeEventsLimit,
          status: MarketStatus.Open,
          is_public: true,
        }),
      result,
    );
  }

  private async warmTrendingEvents(
    result: CacheWarmResult,
  ): Promise<Awaited<ReturnType<MarketsService['getTrendingMarkets']>> | null> {
    return this.captureWarmOperation(
      CACHE_WARMING_KEYS.trendingEvents,
      async () =>
        this.marketsService.getTrendingMarkets({
          page: 1,
          limit: this.strategy.trendingEventsLimit,
        }),
      result,
    );
  }

  private async warmPlatformStatistics(
    result: CacheWarmResult,
  ): Promise<Awaited<
    ReturnType<AnalyticsService['getCategoryAnalytics']>
  > | null> {
    return this.captureWarmOperation(
      CACHE_WARMING_KEYS.platformStatistics,
      () => this.analyticsService.getCategoryAnalytics(),
      result,
    );
  }

  private async warmPopularEventDetails(
    result: CacheWarmResult,
    trendingEvents: Array<{ id: string }>,
  ): Promise<void> {
    const popularIds = trendingEvents
      .slice(0, this.strategy.popularEventDetailsLimit)
      .map((event) => event.id);

    await Promise.all(
      popularIds.map((eventId) =>
        this.captureWarmOperation(
          CACHE_WARMING_KEYS.popularEventDetail(eventId),
          () => this.marketsService.findByIdOrOnChainId(eventId),
          result,
        ),
      ),
    );
  }

  private async captureWarmOperation<T>(
    key: string,
    loader: () => Promise<T>,
    result: CacheWarmResult,
  ): Promise<T | null> {
    try {
      const value = await this.withLoadSlot(loader);
      await this.cacheManager.set(key, value, this.strategy.ttlSeconds * 1000);
      result.warmed.push(key);
      this.logger.debug(`Cache warmed: ${key}`);
      return value;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      result.failed.push({ key, reason });
      this.logger.warn(`Cache warming failed for ${key}: ${reason}`);
      return null;
    }
  }

  /**
   * Bounds how many loaders hit the database at once. Shared by warm cycles
   * and direct `warmLeaderboard` calls, so overlapping callers stay within the
   * limit together.
   */
  private async withLoadSlot<T>(loader: () => Promise<T>): Promise<T> {
    if (this.activeLoads >= this.strategy.concurrency) {
      // The finishing load hands its slot over, so the count is unchanged.
      await new Promise<void>((resolve) => this.waitingLoads.push(resolve));
    } else {
      this.activeLoads++;
    }

    try {
      return await loader();
    } finally {
      const next = this.waitingLoads.shift();
      if (next) {
        next();
      } else {
        this.activeLoads--;
      }
    }
  }
}
