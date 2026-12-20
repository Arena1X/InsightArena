import { Test, TestingModule } from '@nestjs/testing';
import { MarketsController } from './markets.controller';
import { MarketsService } from './markets.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { DisputesService } from '../disputes/disputes.service';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import { OptionalIdempotencyInterceptor } from '../common/idempotency/optional-idempotency.interceptor';
import { User } from '../users/entities/user.entity';
import { CreateMarketDto } from './dto/create-market.dto';
import { ExecutionContext, UnprocessableEntityException } from '@nestjs/common';
import type { Response } from 'express';
import { of } from 'rxjs';
import { Market } from './entities/market.entity';
import { MarketPaginationMode } from './dto/list-markets.dto';

describe('MarketsController', () => {
  let controller: MarketsController;
  let marketsService: jest.Mocked<
    Pick<
      MarketsService,
      | 'create'
      | 'createBulk'
      | 'findAllFiltered'
      | 'findAllByCursor'
      | 'findByIdOrOnChainId'
      | 'computeMarketEtag'
      | 'getComments'
    >
  >;
  let idempotencyService: jest.Mocked<
    Pick<IdempotencyService, 'acquire' | 'complete' | 'release'>
  >;
  let interceptor: OptionalIdempotencyInterceptor;

  const mockUser = {
    id: 'user-uuid-1',
    stellar_address: 'GBRPYHIL',
  } as User;

  beforeEach(async () => {
    marketsService = {
      create: jest.fn(),
      createBulk: jest.fn(),
      findAllFiltered: jest.fn(),
      findAllByCursor: jest.fn(),
      findByIdOrOnChainId: jest.fn(),
      // The real implementation only reads its argument.
      computeMarketEtag: jest.fn(MarketsService.prototype.computeMarketEtag),
      getComments: jest.fn(),
    } as any;

    idempotencyService = {
      acquire: jest.fn(),
      complete: jest.fn(),
      release: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [MarketsController],
      providers: [
        { provide: MarketsService, useValue: marketsService },
        { provide: AnalyticsService, useValue: {} },
        { provide: DisputesService, useValue: {} },
        { provide: IdempotencyService, useValue: idempotencyService },
        OptionalIdempotencyInterceptor,
      ],
    }).compile();

    controller = module.get<MarketsController>(MarketsController);
    interceptor = module.get<OptionalIdempotencyInterceptor>(
      OptionalIdempotencyInterceptor,
    );
  });

  // -------------------------------------------------------------------------
  // Idempotency Tests
  // -------------------------------------------------------------------------
  describe('OptionalIdempotencyInterceptor', () => {
    const makeMockExecutionContext = (
      headers: Record<string, string>,
      body: any,
    ): ExecutionContext => {
      const req = {
        headers,
        body,
        method: 'POST',
        originalUrl: '/markets',
        user: { id: 'user-uuid-1' },
      };
      const res = {
        statusCode: 201,
        setHeader: jest.fn(),
      };
      return {
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => res,
        }),
      } as any;
    };

    it('should bypass idempotency logic if header is missing', async () => {
      const context = makeMockExecutionContext({}, { title: 'New Market' });
      const next = {
        handle: () => of({ id: 'market-1', title: 'New Market' }),
      };

      await interceptor.intercept(context, next);
      expect(idempotencyService.acquire).not.toHaveBeenCalled();
    });

    it('should reject with UnprocessableEntityException if key is not a valid UUID', async () => {
      const context = makeMockExecutionContext(
        { 'idempotency-key': 'not-a-uuid' },
        { title: 'New Market' },
      );
      const next = { handle: () => of({}) };

      await expect(interceptor.intercept(context, next)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('should process normally and complete if key is first used', async () => {
      const key = '123e4567-e89b-12d3-a456-426614174000'; // valid UUID
      const context = makeMockExecutionContext(
        { 'idempotency-key': key },
        { title: 'New Market' },
      );
      const next = {
        handle: () => of({ id: 'market-1', title: 'New Market' }),
      };

      idempotencyService.acquire.mockResolvedValue({
        acquired: true,
        record: { id: 'key-record-id' } as any,
      });

      const obs = await interceptor.intercept(context, next);
      await obs.toPromise();

      expect(idempotencyService.acquire).toHaveBeenCalledWith(
        key,
        'user-uuid-1',
        expect.any(String),
      );
      expect(idempotencyService.complete).toHaveBeenCalledWith(
        'key-record-id',
        201,
        { id: 'market-1', title: 'New Market' },
      );
    });

    it('should replay saved response and set headers if key is replayed with same body', async () => {
      const key = '123e4567-e89b-12d3-a456-426614174000';
      const context = makeMockExecutionContext(
        { 'idempotency-key': key },
        { title: 'New Market' },
      );
      const next = { handle: () => of({}) };

      const res = context.switchToHttp().getResponse();

      idempotencyService.acquire.mockResolvedValue({
        acquired: false,
        record: {
          id: 'key-record-id',
          request_hash: 'same-hash-constructed-by-interceptor',
          response_body: { id: 'market-1', title: 'New Market' },
          status_code: 201,
          in_progress: false,
        } as any,
      });

      // Mock hash generation in the test to match what interceptor does
      const spyAcquire = jest
        .spyOn(idempotencyService, 'acquire')
        .mockImplementation(async (k, u, hash) => {
          return {
            acquired: false,
            record: {
              id: 'key-record-id',
              request_hash: hash,
              response_body: { id: 'market-1', title: 'New Market' },
              status_code: 201,
              in_progress: false,
            } as any,
          };
        });

      const resultObservable = await interceptor.intercept(context, next);
      const result = await resultObservable.toPromise();

      expect(result).toEqual({ id: 'market-1', title: 'New Market' });
      expect(res.setHeader).toHaveBeenCalledWith(
        'idempotency-replayed',
        'true',
      );
      expect(res.statusCode).toBe(201);
    });

    it('should reject with 422 UnprocessableEntityException on key collision with different body', async () => {
      const key = '123e4567-e89b-12d3-a456-426614174000';
      const context = makeMockExecutionContext(
        { 'idempotency-key': key },
        { title: 'New Market' },
      );
      const next = { handle: () => of({}) };

      idempotencyService.acquire.mockResolvedValue({
        acquired: false,
        record: {
          id: 'key-record-id',
          request_hash: 'different-hash',
          in_progress: false,
        } as any,
      });

      await expect(interceptor.intercept(context, next)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  // -------------------------------------------------------------------------
  // Conditional GET Tests
  // -------------------------------------------------------------------------
  describe('getMarketById conditional GET', () => {
    const makeMarket = (overrides: Partial<Market> = {}) =>
      ({
        id: 'market-1',
        is_public: true,
        version: 1,
        updated_at: new Date('2026-11-20T10:00:00.000Z'),
        ...overrides,
      }) as Market;

    const get = async (market: Market, ifNoneMatch?: string) => {
      marketsService.findByIdOrOnChainId.mockResolvedValue(market);
      const res = { setHeader: jest.fn(), status: jest.fn() };
      const body = await controller.getMarketById(
        market.id,
        res as unknown as Response,
        ifNoneMatch,
      );
      const headers = Object.fromEntries(
        res.setHeader.mock.calls as [string, string][],
      );
      return { body, headers, status: res.status };
    };

    it('returns a stable strong ETag and Cache-Control across identical responses', async () => {
      const first = await get(makeMarket());
      const second = await get(makeMarket());

      expect(first.headers.ETag).toMatch(/^"[0-9a-f]{64}"$/);
      expect(second.headers.ETag).toBe(first.headers.ETag);
      expect(first.headers['Cache-Control']).toBe(
        'public, max-age=5, must-revalidate',
      );
    });

    it('returns 304 without a body when If-None-Match matches', async () => {
      const { headers } = await get(makeMarket());

      const { body, status } = await get(makeMarket(), headers.ETag);

      expect(status).toHaveBeenCalledWith(304);
      expect(body).toBeUndefined();
    });

    it.each([
      ['version', { version: 2 }],
      ['updated_at', { updated_at: new Date('2026-11-20T10:00:01.000Z') }],
    ])('returns 200 with a new ETag when %s changed', async (_name, change) => {
      const { headers } = await get(makeMarket());
      const changed = makeMarket(change);

      const result = await get(changed, headers.ETag);

      expect(result.status).not.toHaveBeenCalled();
      expect(result.body).toBe(changed);
      expect(result.headers.ETag).not.toBe(headers.ETag);
    });

    it('keeps non-public markets out of shared caches', async () => {
      const { headers } = await get(makeMarket({ is_public: false }));

      expect(headers['Cache-Control']).toMatch(/^private/);
    });
  });

  // -------------------------------------------------------------------------
  // Pagination totalPages Envelope Tests
  // -------------------------------------------------------------------------
  describe('list pagination envelopes', () => {
    it('listMarkets return pagination metadata totalPages', async () => {
      marketsService.findAllFiltered.mockResolvedValue({
        data: [{ id: 'market-1' }],
        total: 25,
        page: 1,
        limit: 10,
      } as any);

      const res = await controller.listMarkets({ page: 1, limit: 10 });
      expect(res).toEqual({
        data: [{ id: 'market-1' }],
        total: 25,
        page: 1,
        limit: 10,
        totalPages: 3,
      });
    });

    it('listMarkets uses cursor pagination when requested', async () => {
      const page = { data: [], limit: 10, nextCursor: null, hasMore: false };
      marketsService.findAllByCursor.mockResolvedValue(page);

      const res = await controller.listMarkets({
        limit: 10,
        pagination: MarketPaginationMode.Cursor,
      });

      expect(res).toEqual(page);
      expect(marketsService.findAllFiltered).not.toHaveBeenCalled();
    });

    it('getComments return pagination metadata totalPages', async () => {
      marketsService.getComments.mockResolvedValue({
        data: [{ id: 'comment-1' }],
        total: 45,
        page: 2,
        limit: 20,
      } as any);

      const res = await controller.getComments('market-1', {
        page: 2,
        limit: 20,
      });
      expect(res).toEqual({
        data: [{ id: 'comment-1' }],
        total: 45,
        page: 2,
        limit: 20,
        totalPages: 3,
      });
    });
  });
});
