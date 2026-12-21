import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorage } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { RateLimitService } from '../../auth/rate-limit.service';
import { ApiKeyGuard } from './api-key.guard';
import { ApiKeyService } from '../../auth/api-key.service';
import { ApiKey } from '../../auth/entities/api-key.entity';
import { SCOPES_KEY } from '../decorators/scopes.decorator';

describe('ApiKeyGuard', () => {
  let guard: ApiKeyGuard;
  let apiKeyService: jest.Mocked<ApiKeyService>;
  let reflector: jest.Mocked<Reflector>;
  let throttlerStorage: { increment: jest.Mock };
  let setHeader: jest.Mock;

  beforeEach(() => {
    apiKeyService = {
      validateKey: jest.fn(),
      touchLastUsed: jest.fn(),
    } as unknown as jest.Mocked<ApiKeyService>;

    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as jest.Mocked<Reflector>;

    throttlerStorage = {
      increment: jest.fn().mockResolvedValue({
        totalHits: 1,
        timeToExpire: 60,
        isBlocked: false,
        timeToBlockExpire: 0,
      }),
    };
    setHeader = jest.fn();

    // Real service with default config, so headers reflect the resolved limit.
    const rateLimitService = new RateLimitService(
      throttlerStorage as unknown as ThrottlerStorage,
      { get: () => undefined } as unknown as ConfigService,
    );

    guard = new ApiKeyGuard(apiKeyService, reflector, rateLimitService);
  });

  const mockExecutionContext = (
    headers: Record<string, string> = {},
  ): ExecutionContext => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ headers }),
        getResponse: () => ({ setHeader }),
      }),
      getHandler: jest.fn(),
      getClass: jest.fn(),
    } as unknown as ExecutionContext;
  };

  it('should throw UnauthorizedException if X-API-Key header is missing', async () => {
    const context = mockExecutionContext();

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should validate the key and allow access when no scopes are required', async () => {
    const context = mockExecutionContext({ 'x-api-key': 'ia_validkey' });
    const mockApiKey = {
      id: 'key1',
      user: { id: 'user1' },
      scopes: [],
    } as unknown as ApiKey;

    apiKeyService.validateKey.mockResolvedValue(mockApiKey);
    reflector.getAllAndOverride.mockReturnValue(undefined);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(apiKeyService.validateKey).toHaveBeenCalledWith('ia_validkey');
    expect(apiKeyService.touchLastUsed).toHaveBeenCalledWith(mockApiKey);
  });

  it('should allow access when the key has all required scopes', async () => {
    const context = mockExecutionContext({ 'x-api-key': 'ia_validkey' });
    const mockApiKey = {
      id: 'key1',
      user: { id: 'user1' },
      scopes: ['markets:read', 'predictions:write'],
    } as unknown as ApiKey;

    apiKeyService.validateKey.mockResolvedValue(mockApiKey);
    reflector.getAllAndOverride.mockReturnValue(['markets:read']);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
  });

  it('should throw ForbiddenException if the key lacks a required scope', async () => {
    const context = mockExecutionContext({ 'x-api-key': 'ia_validkey' });
    const mockApiKey = {
      id: 'key1',
      user: { id: 'user1' },
      scopes: ['markets:read'], // Missing 'predictions:write'
    } as unknown as ApiKey;

    apiKeyService.validateKey.mockResolvedValue(mockApiKey);
    reflector.getAllAndOverride.mockReturnValue([
      'markets:read',
      'predictions:write',
    ]);

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(guard.canActivate(context)).rejects.toThrow(
      'API key missing required scope(s): predictions:write',
    );
  });

  it('should populate the request with the user and apiKey', async () => {
    const req = { headers: { 'x-api-key': 'ia_validkey' } } as any;
    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ setHeader }),
      }),
      getHandler: jest.fn(),
      getClass: jest.fn(),
    } as unknown as ExecutionContext;

    const mockUser = { id: 'user1' };
    const mockApiKey = {
      id: 'key1',
      user: mockUser,
      scopes: [],
    } as unknown as ApiKey;

    apiKeyService.validateKey.mockResolvedValue(mockApiKey);
    reflector.getAllAndOverride.mockReturnValue(undefined);

    await guard.canActivate(context);

    expect(req.user).toBe(mockUser);
    expect(req.apiKey).toBe(mockApiKey);
  });

  describe('rate limiting', () => {
    const makeKey = (rate_limit: number | null) =>
      ({
        id: 'key1',
        user: { id: 'user1' },
        scopes: [],
        rate_limit,
      }) as unknown as ApiKey;

    it.each([
      ['a higher override', 1000, '1000', '999'],
      ['no override', null, '100', '99'],
    ])(
      'sets headers for the effective limit with %s',
      async (_name, rateLimit, limit, remaining) => {
        apiKeyService.validateKey.mockResolvedValue(makeKey(rateLimit));

        await guard.canActivate(
          mockExecutionContext({ 'x-api-key': 'ia_validkey' }),
        );

        expect(setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', limit);
        expect(setHeader).toHaveBeenCalledWith(
          'X-RateLimit-Remaining',
          remaining,
        );
        expect(setHeader).toHaveBeenCalledWith('X-RateLimit-Reset', '60');
        expect(setHeader).not.toHaveBeenCalledWith(
          'Retry-After',
          expect.anything(),
        );
      },
    );

    it('throws 429 with Retry-After once the key is over its limit', async () => {
      apiKeyService.validateKey.mockResolvedValue(makeKey(null));
      throttlerStorage.increment.mockResolvedValue({
        totalHits: 101,
        timeToExpire: 30,
        isBlocked: true,
        timeToBlockExpire: 45,
      });

      await expect(
        guard.canActivate(mockExecutionContext({ 'x-api-key': 'ia_validkey' })),
      ).rejects.toBeInstanceOf(ThrottlerException);

      expect(setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '0');
      expect(setHeader).toHaveBeenCalledWith('Retry-After', '45');
    });
  });
});
