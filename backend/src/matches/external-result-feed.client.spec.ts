import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { HttpExternalResultFeedClient } from './external-result-feed.client';

describe('HttpExternalResultFeedClient', () => {
  it('uses the configured feed URL and credential and responds to config changes', async () => {
    let url = 'https://feed-one.test/results';
    const config = {
      getOrThrow: jest.fn(() => url),
      get: jest.fn(() => 'secret'),
    } as unknown as ConfigService;
    const http = {
      get: jest.fn(() => of({ data: [] })),
    } as unknown as HttpService;
    const client = new HttpExternalResultFeedClient(http, config);

    await client.fetchResults();
    url = 'https://feed-two.test/results';
    await client.fetchResults();

    expect(http.get).toHaveBeenNthCalledWith(
      1,
      'https://feed-one.test/results',
      { headers: { Authorization: 'Bearer secret' } },
    );
    expect(http.get).toHaveBeenNthCalledWith(
      2,
      'https://feed-two.test/results',
      { headers: { Authorization: 'Bearer secret' } },
    );
  });

  it('reads the URL and credential of a named source', async () => {
    const values: Record<string, string> = {
      MATCH_RESULTS_SOURCE_SPORT_RADAR_URL: 'https://radar.test/results',
      MATCH_RESULTS_SOURCE_SPORT_RADAR_CREDENTIAL: 'radar-secret',
    };
    const config = {
      getOrThrow: jest.fn((key: string) => values[key]),
      get: jest.fn((key: string) => values[key]),
    } as unknown as ConfigService;
    const http = {
      get: jest.fn(() => of({ data: [] })),
    } as unknown as HttpService;

    await new HttpExternalResultFeedClient(http, config).fetchResults(
      'sport-radar',
    );

    expect(http.get).toHaveBeenCalledWith('https://radar.test/results', {
      headers: { Authorization: 'Bearer radar-secret' },
    });
  });
});
