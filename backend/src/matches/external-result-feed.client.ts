import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom, timeout } from 'rxjs';
import { WinningTeam } from './entities/match.entity';

export interface ExternalMatchResultPayload {
  externalId: string;
  homeScore: number;
  awayScore: number;
  winningTeam: WinningTeam;
}

export const EXTERNAL_RESULT_FEED_CLIENT = Symbol(
  'EXTERNAL_RESULT_FEED_CLIENT',
);

/** Source backed by MATCH_RESULTS_FEED_URL / MATCH_RESULTS_FEED_CREDENTIAL. */
export const DEFAULT_RESULT_SOURCE = 'external_feed';

/** A source that hasn't answered within this window is treated as unavailable. */
const FEED_TIMEOUT_MS = 10_000;

export interface ExternalResultFeedClient {
  /** Fetches results from the named source; rejects when it is unavailable. */
  fetchResults(source?: string): Promise<ExternalMatchResultPayload[]>;
}

@Injectable()
export class HttpExternalResultFeedClient implements ExternalResultFeedClient {
  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  async fetchResults(
    source: string = DEFAULT_RESULT_SOURCE,
  ): Promise<ExternalMatchResultPayload[]> {
    const prefix = this.configPrefix(source);
    const url = this.configService.getOrThrow<string>(`${prefix}_URL`);
    const credential = this.configService.get<string>(`${prefix}_CREDENTIAL`);
    const response = await firstValueFrom(
      this.httpService
        .get<ExternalMatchResultPayload[]>(url, {
          headers: credential ? { Authorization: `Bearer ${credential}` } : {},
        })
        .pipe(timeout(FEED_TIMEOUT_MS)),
    );
    return response.data;
  }

  /** e.g. `sport-radar` → `MATCH_RESULTS_SOURCE_SPORT_RADAR`. */
  private configPrefix(source: string): string {
    if (source === DEFAULT_RESULT_SOURCE) return 'MATCH_RESULTS_FEED';
    const key = source.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    return `MATCH_RESULTS_SOURCE_${key}`;
  }
}
