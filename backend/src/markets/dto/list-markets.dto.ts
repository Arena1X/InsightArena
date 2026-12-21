import { IsOptional, IsString, IsBoolean, IsEnum } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

export enum MarketStatus {
  Open = 'open',
  Resolved = 'resolved',
  Cancelled = 'cancelled',
}

export enum MarketPaginationMode {
  Offset = 'offset',
  Cursor = 'cursor',
}

/**
 * Query DTO for the GET /markets list endpoint.
 * Extends the shared PaginationQueryDto (page, limit with 1–100 max).
 */
export class ListMarketsDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter by category' })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({
    description: 'Filter by status',
    enum: MarketStatus,
  })
  @IsOptional()
  @IsEnum(MarketStatus)
  status?: MarketStatus;

  @ApiPropertyOptional({ description: 'Filter by public/private' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  is_public?: boolean;

  @ApiPropertyOptional({ description: 'Keyword search on title' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Pagination mode. `cursor` pages newest-first with stable keyset cursors; ' +
      '`offset` is the legacy page/limit mode. Defaults to `cursor` when a ' +
      'cursor is sent, otherwise to `offset`.',
    enum: MarketPaginationMode,
  })
  @IsOptional()
  @IsEnum(MarketPaginationMode)
  pagination?: MarketPaginationMode;

  @ApiPropertyOptional({
    description:
      'Opaque `nextCursor` from the previous page. Keep the same filters while ' +
      'paging. Invalid or expired cursors are rejected with 400.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}

/** Whether a listing request should use cursor rather than offset pagination. */
export function usesCursorPagination(
  query: Pick<ListMarketsDto, 'pagination' | 'cursor'>,
): boolean {
  if (query.pagination) {
    return query.pagination === MarketPaginationMode.Cursor;
  }
  return query.cursor !== undefined;
}

export class PaginatedMarketsResponse {
  data: any[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export class CursorPaginatedMarketsResponse {
  data: any[];
  limit: number;
  /** Cursor for the next page; null on the last page. */
  nextCursor: string | null;
  hasMore: boolean;
}
