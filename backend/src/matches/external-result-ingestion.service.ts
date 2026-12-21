import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Match, MatchDisputeStatus } from './entities/match.entity';
import {
  ExternalMatchResult,
  ExternalResultStatus,
} from './entities/external-match-result.entity';
import { MatchResultDivergence } from './entities/match-result-divergence.entity';
import {
  DEFAULT_RESULT_SOURCE,
  EXTERNAL_RESULT_FEED_CLIENT,
} from './external-result-feed.client';
import type {
  ExternalResultFeedClient,
  ExternalMatchResultPayload,
} from './external-result-feed.client';
import { NotificationGeneratorService } from '../notifications/notification-generator.service';

/** A result together with the name of the source that reported it. */
interface SourcedResult {
  source: string;
  result: ExternalMatchResultPayload;
}

@Injectable()
export class ExternalResultIngestionService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ExternalResultIngestionService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @InjectRepository(Match)
    private readonly matchRepository: Repository<Match>,
    @InjectRepository(ExternalMatchResult)
    private readonly resultRepository: Repository<ExternalMatchResult>,
    @InjectRepository(MatchResultDivergence)
    private readonly divergenceRepository: Repository<MatchResultDivergence>,
    @Inject(EXTERNAL_RESULT_FEED_CLIENT)
    private readonly feedClient: ExternalResultFeedClient,
    private readonly notificationGenerator: NotificationGeneratorService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    const interval = this.configService.get<number>(
      'MATCH_RESULTS_POLL_INTERVAL_MS',
      60000,
    );
    if (
      interval > 0 &&
      (this.configService.get<string>('MATCH_RESULTS_FEED_URL') ||
        this.configService.get<string>('MATCH_RESULTS_SOURCES'))
    ) {
      this.timer = setInterval(() => void this.ingest(), interval);
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Polls every configured source and resolves each match to the result from
   * the highest-priority source that reported it. Unavailable sources are
   * skipped, so the next source in priority order takes over.
   */
  async ingest(): Promise<void> {
    const sources = this.getSourcesByPriority();
    const responses = await Promise.all(
      sources.map((source) => this.fetchFromSource(source)),
    );

    // Responses are in priority order, so each match's candidates are too.
    const candidatesByMatch = new Map<string, SourcedResult[]>();
    for (const candidate of responses.flat()) {
      const { externalId } = candidate.result;
      const candidates = candidatesByMatch.get(externalId);
      if (candidates) candidates.push(candidate);
      else candidatesByMatch.set(externalId, [candidate]);
    }

    for (const [winner, ...others] of candidatesByMatch.values()) {
      await this.processResult(winner, others);
    }
  }

  /** Source names from MATCH_RESULTS_SOURCES, highest priority first. */
  private getSourcesByPriority(): string[] {
    const configured = this.configService.get<string>(
      'MATCH_RESULTS_SOURCES',
      '',
    );
    const sources = (configured ?? '')
      .split(',')
      .map((source) => source.trim())
      .filter(Boolean);
    return sources.length > 0 ? [...new Set(sources)] : [DEFAULT_RESULT_SOURCE];
  }

  private async fetchFromSource(source: string): Promise<SourcedResult[]> {
    try {
      const results = await this.feedClient.fetchResults(source);
      if (!Array.isArray(results)) {
        throw new Error('unexpected response format');
      }
      return results.map((result) => ({ source, result }));
    } catch (error) {
      this.logger.warn(
        `External result source unavailable: ${source} (${error instanceof Error ? error.message : String(error)})`,
      );
      return [];
    }
  }

  private async processResult(
    { source, result }: SourcedResult,
    others: SourcedResult[],
  ): Promise<void> {
    const match = await this.matchRepository.findOne({
      where: { external_id: result.externalId },
    });
    if (!match) {
      this.logger.warn(`Unmatched external result: ${result.externalId}`);
      return;
    }

    if (
      match.result_submitted &&
      (match.home_score !== result.homeScore ||
        match.away_score !== result.awayScore ||
        match.winning_team !== result.winningTeam)
    ) {
      this.logger.warn(`Conflicting external result: ${result.externalId}`);
      await this.recordDivergence(
        match,
        'match_submitted_result',
        {
          home_score: match.home_score,
          away_score: match.away_score,
          winning_team: match.winning_team,
        },
        source,
        result,
      );
      return;
    }

    if (!match.result_submitted) {
      for (const other of others) {
        if (this.isSameResult(result, other.result)) continue;
        this.logger.warn(
          `External sources disagree on ${result.externalId}: ${source} vs ${other.source}`,
        );
        await this.recordDivergence(
          match,
          source,
          this.toDivergenceValue(result),
          other.source,
          other.result,
        );
      }
    }

    const queued = await this.resultRepository.findOne({
      where: { match: { id: match.id } },
    });
    if (queued) {
      if (
        queued.home_score !== result.homeScore ||
        queued.away_score !== result.awayScore ||
        queued.winning_team !== result.winningTeam
      ) {
        this.logger.warn(
          `Conflicting queued external result: ${result.externalId}`,
        );
        await this.recordDivergence(
          match,
          'queued_external_result',
          {
            home_score: queued.home_score,
            away_score: queued.away_score,
            winning_team: queued.winning_team,
          },
          source,
          result,
        );
      }
      return;
    }

    await this.resultRepository.save(
      this.resultRepository.create({
        match,
        external_id: result.externalId,
        home_score: result.homeScore,
        away_score: result.awayScore,
        winning_team: result.winningTeam,
        status: ExternalResultStatus.PENDING_CONFIRMATION,
      }),
    );
  }

  private isSameResult(
    a: ExternalMatchResultPayload,
    b: ExternalMatchResultPayload,
  ): boolean {
    return (
      a.homeScore === b.homeScore &&
      a.awayScore === b.awayScore &&
      a.winningTeam === b.winningTeam
    );
  }

  private toDivergenceValue(
    result: ExternalMatchResultPayload,
  ): Record<string, unknown> {
    return {
      home_score: result.homeScore,
      away_score: result.awayScore,
      winning_team: result.winningTeam,
    };
  }

  /**
   * Quarantines a match on two-source disagreement: persists an immutable
   * divergence record, marks the match DISPUTED_SOURCE (so nothing treats
   * it as a settled result), and alerts admins. Never applies either
   * source's value to the match. Sources are polled repeatedly, so a
   * disagreement that is already on record is not recorded again.
   */
  private async recordDivergence(
    match: Match,
    sourceAName: string,
    sourceAValue: Record<string, unknown>,
    sourceBName: string,
    result: ExternalMatchResultPayload,
  ): Promise<void> {
    const sourceBValue = this.toDivergenceValue(result);
    const recorded = await this.divergenceRepository.find({
      where: {
        match: { id: match.id },
        source_a_name: sourceAName,
        source_b_name: sourceBName,
      },
    });
    const alreadyRecorded = recorded.some(
      (divergence) =>
        this.isSameValue(divergence.source_a_value, sourceAValue) &&
        this.isSameValue(divergence.source_b_value, sourceBValue),
    );
    if (alreadyRecorded) return;

    await this.divergenceRepository.save(
      this.divergenceRepository.create({
        match,
        source_a_name: sourceAName,
        source_a_value: sourceAValue,
        source_b_name: sourceBName,
        source_b_value: sourceBValue,
      }),
    );

    match.dispute_status = MatchDisputeStatus.DISPUTED_SOURCE;
    await this.matchRepository.save(match);

    await this.notificationGenerator.notifyOracleDivergence({
      matchId: match.id,
      sourceAName,
      sourceBName,
    });
  }

  private isSameValue(
    a: Record<string, unknown>,
    b: Record<string, unknown>,
  ): boolean {
    return (
      a.home_score === b.home_score &&
      a.away_score === b.away_score &&
      a.winning_team === b.winning_team
    );
  }
}
