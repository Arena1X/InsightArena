import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiKey } from '../../auth/entities/api-key.entity';
import { ApiKeyService } from '../../auth/api-key.service';
import { RateLimitService } from '../../auth/rate-limit.service';
import { SCOPES_KEY } from '../decorators/scopes.decorator';
import {
  RateLimitHeaderResponse,
  setRateLimitHeaders,
} from '../rate-limit-headers.util';

interface ApiKeyRequest extends Request {
  // other guards (JwtAuthGuard) populate request.user.
  // Keep it permissive to satisfy TS Request typing.
  user?: any;
  apiKey?: ApiKey;
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly apiKeyService: ApiKeyService,
    private readonly reflector: Reflector,
    private readonly rateLimitService: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ApiKeyRequest>();

    const rawKey = request.headers['x-api-key'];

    if (!rawKey || typeof rawKey !== 'string') {
      throw new UnauthorizedException('X-API-Key header is required');
    }

    // Throws 401 if key is invalid, revoked, or expired
    const apiKey = await this.apiKeyService.validateKey(rawKey);

    // Populate request.user from the key's owner (mirrors JWT guard behaviour)
    request.user = apiKey.user;
    request.apiKey = apiKey;

    await this.enforceRateLimit(context, apiKey);

    // Scope enforcement — returns 403 when key lacks a required scope
    const requiredScopes = this.reflector.getAllAndOverride<string[]>(
      SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredScopes && requiredScopes.length > 0) {
      const missing = requiredScopes.filter(
        (scope) => !apiKey.scopes.includes(scope),
      );
      if (missing.length > 0) {
        throw new ForbiddenException(
          `API key missing required scope(s): ${missing.join(', ')}`,
        );
      }
    }

    // Throttled last_used_at update — fire-and-forget, never blocks the request
    this.apiKeyService.touchLastUsed(apiKey);

    return true;
  }

  /**
   * Counts the request against the key's effective limit and reports it via
   * the X-RateLimit-* headers. Lives here rather than in the global throttler
   * because the override can only be trusted once the key is validated.
   */
  private async enforceRateLimit(
    context: ExecutionContext,
    apiKey: ApiKey,
  ): Promise<void> {
    const usage = await this.rateLimitService.consumeForApiKey(apiKey);

    setRateLimitHeaders(
      context.switchToHttp().getResponse<RateLimitHeaderResponse>(),
      {
        limit: usage.limit,
        remaining: usage.remaining,
        resetSeconds: usage.resetSeconds,
        retryAfterSeconds: usage.isBlocked
          ? usage.retryAfterSeconds
          : undefined,
      },
    );

    if (usage.isBlocked) {
      throw new ThrottlerException();
    }
  }
}
