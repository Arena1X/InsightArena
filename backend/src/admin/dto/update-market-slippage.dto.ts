import { IsNumber, IsOptional, Min, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateMarketSlippageDto {
  @ApiProperty({
    description:
      'Per-market slippage tolerance in basis points (0-5000). ' +
      'Set to null to revert to global default (0 bps). ' +
      '100 bps = 1%, 500 bps = 5%, etc.',
    example: 100,
    minimum: 0,
    maximum: 5000,
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(5000)
  slippage_tolerance_bps?: number | null;
}
