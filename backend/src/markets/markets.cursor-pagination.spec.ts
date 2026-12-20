import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { DataSource } from 'typeorm';
import { SorobanService } from '../soroban/soroban.service';
import { UsersService } from '../users/users.service';
import { Prediction } from '../predictions/entities/prediction.entity';
import { SearchService } from '../search/search.service';
import { WebhookDispatcherService } from '../webhooks/services/webhook-dispatcher.service';
import {
  MarketPaginationMode,
  usesCursorPagination,
} from './dto/list-markets.dto';
import { Comment } from './entities/comment.entity';
import { MarketPriceSnapshot } from './entities/market-price-snapshot.entity';
import { MarketTemplate } from './entities/market-template.entity';
import { Market } from './entities/market.entity';
import { UserBookmark } from './entities/user-bookmark.entity';
import { MARKET_CURSOR_TTL_MS, encodeMarketCursor } from './market-cursor.util';
import { MarketSettlementScheduler } from './market-settlement.scheduler';
import { MarketsService } from './markets.service';

interface Row {
  id: string;
  createdAt: string;
}

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const compareRows = (a: Row, b: Row) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Emulates the keyset query over an in-memory table. */
class FakeQueryBuilder {
  private after: Row | null = null;
  private max = Infinity;

  constructor(private readonly rows: Row[]) {}

  leftJoinAndSelect = () => this;
  addSelect = () => this;
  orderBy = () => this;
  addOrderBy = () => this;

  andWhere = (_sql: string, params?: Record<string, string>) => {
    if (params?.cursorId) {
      this.after = { id: params.cursorId, createdAt: params.cursorCreatedAt };
    }
    return this;
  };

  limit = (max: number) => {
    this.max = max;
    return this;
  };

  getRawAndEntities = () => {
    const page = [...this.rows]
      .sort((a, b) => compareRows(b, a))
      .filter((row) => !this.after || compareRows(row, this.after) < 0)
      .slice(0, this.max);
    return Promise.resolve({
      entities: page.map((row) => ({ id: row.id })),
      raw: page.map((row) => ({ cursor_created_at: row.createdAt })),
    });
  };
}

describe('Markets cursor pagination', () => {
  let service: MarketsService;
  let rows: Row[];

  beforeEach(async () => {
    // Rows 1-5 differ only by microseconds; 6 and 7 share a timestamp exactly.
    rows = [1, 2, 3, 4, 5].map((n) => ({
      id: uuid(n),
      createdAt: `2026-11-20 10:00:00.12340${n}`,
    }));
    rows.push(
      { id: uuid(6), createdAt: '2026-11-20 10:00:00.5' },
      { id: uuid(7), createdAt: '2026-11-20 10:00:00.5' },
    );

    const module = await Test.createTestingModule({
      providers: [
        MarketsService,
        {
          provide: getRepositoryToken(Market),
          useValue: { createQueryBuilder: () => new FakeQueryBuilder(rows) },
        },
        { provide: getRepositoryToken(Comment), useValue: {} },
        { provide: getRepositoryToken(MarketTemplate), useValue: {} },
        { provide: getRepositoryToken(UserBookmark), useValue: {} },
        { provide: getRepositoryToken(Prediction), useValue: {} },
        { provide: getRepositoryToken(MarketPriceSnapshot), useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: SorobanService, useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: WebhookDispatcherService, useValue: {} },
        { provide: SearchService, useValue: {} },
        { provide: CACHE_MANAGER, useValue: {} },
        { provide: MarketSettlementScheduler, useValue: {} },
      ],
    }).compile();

    service = module.get(MarketsService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('never duplicates or skips rows when markets are created between pages', async () => {
    const originalIds = rows.map((row) => row.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    let created = 100;

    do {
      const page = await service.findAllByCursor({ limit: 2, cursor });
      seen.push(...page.data.map((market) => market.id as string));
      cursor = page.nextCursor ?? undefined;

      rows.push({ id: uuid(created++), createdAt: '2026-11-21 10:00:00' });
    } while (cursor);

    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...originalIds].sort());
  });

  it('returns a null nextCursor and hasMore=false on the last page', async () => {
    const first = await service.findAllByCursor({ limit: 4 });
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const last = await service.findAllByCursor({
      limit: 4,
      cursor: first.nextCursor as string,
    });
    expect(last.data).toHaveLength(3);
    expect(last.hasMore).toBe(false);
    expect(last.nextCursor).toBeNull();
  });

  it('does not report another page when the last page is exactly full', async () => {
    const page = await service.findAllByCursor({ limit: rows.length });

    expect(page.data).toHaveLength(rows.length);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['an empty value', ''],
    ['JSON null', Buffer.from('null').toString('base64url')],
    [
      'a non-uuid id',
      encodeMarketCursor({ createdAt: '2026-11-20 10:00:00', id: 'x' }),
    ],
    [
      'an impossible date',
      encodeMarketCursor({ createdAt: '2026-02-30 10:00:00', id: uuid(1) }),
    ],
  ])('rejects %s with a 400 and a clear message', async (_name, cursor) => {
    const request = service.findAllByCursor({ cursor });

    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toThrow('Invalid cursor');
  });

  it('rejects an expired cursor with a 400 and a clear message', async () => {
    const cursor = encodeMarketCursor({
      createdAt: rows[0].createdAt,
      id: rows[0].id,
    });
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + MARKET_CURSOR_TTL_MS + 1000);

    const request = service.findAllByCursor({ cursor });

    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toThrow('Cursor has expired');
  });
});

describe('usesCursorPagination', () => {
  it('keeps offset pagination for existing clients', () => {
    expect(usesCursorPagination({})).toBe(false);
  });

  it('uses cursor pagination when requested or when a cursor is sent', () => {
    expect(
      usesCursorPagination({ pagination: MarketPaginationMode.Cursor }),
    ).toBe(true);
    expect(usesCursorPagination({ cursor: 'abc' })).toBe(true);
  });

  it('honours an explicit offset flag', () => {
    expect(
      usesCursorPagination({
        pagination: MarketPaginationMode.Offset,
        cursor: 'abc',
      }),
    ).toBe(false);
  });
});
