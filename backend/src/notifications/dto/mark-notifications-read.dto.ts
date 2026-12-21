import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsOptional, Min } from 'class-validator';

/** Exactly one of `notificationIds` or `all: true` must be provided. */
export class MarkNotificationsReadDto {
  @ApiPropertyOptional({
    description:
      'Notification IDs to mark as read. IDs not owned by the user are ignored.',
    type: [Number],
    example: [1, 2, 3],
  })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Type(() => Number)
  notificationIds?: number[];

  @ApiPropertyOptional({
    description: 'Mark every unread notification of the user as read',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  all?: boolean;
}
