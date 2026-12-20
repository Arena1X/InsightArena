import { IsInt, Min, ValidateIf } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class SetApiKeyRateLimitDto {
  @ApiProperty({
    example: 1000,
    minimum: 1,
    nullable: true,
    type: Number,
    description:
      'Requests allowed per default-tier window. Only raises the ceiling: values below the default tier have no effect. Send null to remove the override.',
  })
  @ValidateIf((dto: SetApiKeyRateLimitDto) => dto.rate_limit !== null)
  @IsInt()
  @Min(1)
  rate_limit: number | null;
}
