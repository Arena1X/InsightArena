import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'fs';
import { AuthService } from '../auth/auth.service';
import { VerifyChallengeDto } from '../auth/dto/verify-challenge.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ThrottleTier } from '../common/decorators/throttle-tier.decorator';
import { User } from '../users/entities/user.entity';
import { AccountService } from './account.service';

@Controller('account')
export class AccountController {
  constructor(
    private readonly accountService: AccountService,
    private readonly authService: AuthService,
  ) {}

  @Post('export')
  requestExport(@CurrentUser() user: User) {
    return this.accountService.requestExport(user.id);
  }

  @Get('export/:jobId')
  getExportStatus(@CurrentUser() user: User, @Param('jobId') jobId: string) {
    return this.accountService.getExportStatus(user.id, jobId);
  }

  @Get('export/:jobId/download')
  async downloadExport(
    @CurrentUser() user: User,
    @Param('jobId') jobId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const filePath = await this.accountService.downloadExport(user.id, jobId);
    res.set({
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="export-${jobId}.json"`,
    });
    return new StreamableFile(createReadStream(filePath));
  }

  @Delete()
  @HttpCode(204)
  async deleteAccount(@CurrentUser() user: User): Promise<void> {
    await this.accountService.deleteAccount(user.id);
  }

  /**
   * Restores a soft-deleted account within its grace period. Login is blocked
   * for such accounts, so the caller proves ownership by signing a challenge
   * from POST /auth/challenge instead of sending an access token.
   */
  @Public()
  @ThrottleTier('auth')
  @Post('restore')
  @HttpCode(200)
  async restoreAccount(
    @Body() dto: VerifyChallengeDto,
  ): Promise<{ restored: true }> {
    this.authService.verifyWalletOwnership(
      dto.stellar_address,
      dto.signed_challenge,
    );
    await this.accountService.restoreAccount(dto.stellar_address);
    return { restored: true };
  }
}
