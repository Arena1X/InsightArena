import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';
import { PROFILE_VISIBILITY_VALUES } from '../profile-visibility';
import type {
  ProfileVisibility,
  ProfileVisibilitySettings,
} from '../profile-visibility';

const IsVisibility = (): PropertyDecorator => (target, propertyKey) => {
  ApiPropertyOptional({ enum: PROFILE_VISIBILITY_VALUES })(target, propertyKey);
  ValidateIf((_, value: unknown) => value !== undefined)(target, propertyKey);
  IsIn(PROFILE_VISIBILITY_VALUES)(target, propertyKey);
};

/** Fields left out keep their current visibility. */
export class UpdateProfileVisibilityDto
  implements Partial<ProfileVisibilitySettings>
{
  @IsVisibility()
  username?: ProfileVisibility;

  @IsVisibility()
  reputation_score?: ProfileVisibility;

  @IsVisibility()
  total_predictions?: ProfileVisibility;

  @IsVisibility()
  correct_predictions?: ProfileVisibility;

  @IsVisibility()
  created_at?: ProfileVisibility;

  @IsVisibility()
  predictions?: ProfileVisibility;

  @IsVisibility()
  competitions?: ProfileVisibility;
}
