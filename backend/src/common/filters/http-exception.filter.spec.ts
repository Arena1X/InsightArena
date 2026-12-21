import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InsufficientLiquidityException } from '../../predictions/exceptions/insufficient-liquidity.exception';
import { MarketClosedException } from '../../predictions/exceptions/market-closed.exception';
import { ApiErrorEnvelope, HttpExceptionFilter } from './http-exception.filter';
import { QueryFailedError } from 'typeorm';

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;
  let mockResponse: {
    status: jest.Mock;
    json: jest.Mock;
  };
  let mockRequest: Record<string, any>;
  let mockHost: Partial<ArgumentsHost>;

  beforeEach(() => {
    filter = new HttpExceptionFilter();

    mockResponse = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockRequest = {
      method: 'GET',
      url: '/test',
    };

    mockHost = {
      switchToHttp: jest.fn().mockReturnValue({
        getResponse: jest.fn().mockReturnValue(mockResponse),
        getRequest: jest.fn().mockReturnValue(mockRequest),
      }),
    };
  });

  describe('catch', () => {
    it('should be defined', () => {
      expect(filter).toBeDefined();
    });

    it('should handle HttpException with 400 status', () => {
      const exception = new HttpException(
        'Bad request',
        HttpStatus.BAD_REQUEST,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'BAD_REQUEST',
            message: 'Bad request',
            details: null,
          },
        }),
      );
    });

    it('should handle HttpException with object response body', () => {
      const exception = new HttpException(
        { message: ['Field is required', 'Invalid format'] },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Field is required, Invalid format',
            details: ['Field is required', 'Invalid format'],
          },
        }),
      );
    });

    it('should handle HttpException with string response body', () => {
      const exception = new HttpException(
        'Unauthorized access',
        HttpStatus.UNAUTHORIZED,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Unauthorized access',
            details: null,
          },
        }),
      );
    });

    it('should handle QueryFailedError with unique violation', () => {
      const exception = Object.create(QueryFailedError.prototype);
      exception.code = '23505'; // PostgreSQL unique violation

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'DUPLICATE_RECORD',
            message: 'A record with these details already exists.',
            details: null,
          },
        }),
      );
    });

    it('should handle QueryFailedError with generic database error', () => {
      const exception = Object.create(QueryFailedError.prototype);
      exception.code = '42000'; // Generic database error

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'DATABASE_ERROR',
            message: 'Internal server error',
            details: null,
          },
        }),
      );
    });

    it('should handle generic unknown exceptions', () => {
      const exception = new Error('Unknown error');

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Internal server error',
            details: null,
          },
        }),
      );
    });

    it('should return response with timestamp', () => {
      const exception = new HttpException('Test', HttpStatus.BAD_REQUEST);

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          timestamp: expect.any(String),
        }),
      );
    });

    it('should handle HttpException with message array', () => {
      const exception = new HttpException(
        { message: ['error1', 'error2', 'error3'] },
        HttpStatus.BAD_REQUEST,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'error1, error2, error3',
            details: ['error1', 'error2', 'error3'],
          },
        }),
      );
    });

    it('should handle 404 Not Found exception', () => {
      const exception = new HttpException(
        'Resource not found',
        HttpStatus.NOT_FOUND,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Resource not found',
            details: null,
          },
        }),
      );
    });

    it('should handle 403 Forbidden exception', () => {
      const exception = new HttpException(
        'Access forbidden',
        HttpStatus.FORBIDDEN,
      );

      filter.catch(exception, mockHost as ArgumentsHost);

      expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.FORBIDDEN);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Access forbidden',
            details: null,
          },
        }),
      );
    });
  });

  describe('error codes', () => {
    const envelopeFor = (exception: unknown) => {
      mockResponse.json.mockClear();
      filter.catch(exception, mockHost as ArgumentsHost);
      return mockResponse.json.mock.calls[0][0] as ApiErrorEnvelope;
    };
    const uniqueViolation = () =>
      new QueryFailedError(
        'INSERT',
        [],
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );

    it.each([
      [new BadRequestException('x'), 'BAD_REQUEST'],
      [new BadRequestException(['x']), 'VALIDATION_FAILED'],
      [new UnauthorizedException(), 'UNAUTHORIZED'],
      [new ForbiddenException(), 'FORBIDDEN'],
      [new NotFoundException(), 'NOT_FOUND'],
      [new ConflictException(), 'CONFLICT'],
      [new PayloadTooLargeException(), 'PAYLOAD_TOO_LARGE'],
      [new HttpException('x', 429), 'TOO_MANY_REQUESTS'],
      [new ServiceUnavailableException(), 'SERVICE_UNAVAILABLE'],
      [new HttpException('x', 418), 'BAD_REQUEST'],
      [uniqueViolation(), 'DUPLICATE_RECORD'],
      [new MarketClosedException('closed'), 'MARKET_CLOSED'],
      [new Error('x'), 'INTERNAL_SERVER_ERROR'],
    ])('maps %p to its documented code %s', (exception, code) => {
      expect(envelopeFor(exception).error.code).toBe(code);
    });

    it('uses the same envelope shape for every error type', () => {
      const exceptions = [
        new BadRequestException(['a', 'b']),
        new NotFoundException('missing'),
        new HttpException('plain string', 403),
        new MarketClosedException('closed'),
        uniqueViolation(),
        new Error('boom'),
        'not even an error',
      ];

      for (const exception of exceptions) {
        const envelope = envelopeFor(exception);
        expect(Object.keys(envelope)).toEqual([
          'success',
          'error',
          'timestamp',
        ]);
        expect(Object.keys(envelope.error)).toEqual([
          'code',
          'message',
          'details',
        ]);
        expect(typeof envelope.error.code).toBe('string');
        expect(typeof envelope.error.message).toBe('string');
      }
    });

    it('exposes the structured details of a domain exception', () => {
      const exception = new InsufficientLiquidityException('1', '2', '3');

      expect(envelopeFor(exception).error).toEqual({
        code: 'INSUFFICIENT_LIQUIDITY',
        message: 'Market has insufficient liquidity to price this prediction',
        details: { actualPrice: '1', actualShares: '2', minShares: '3' },
      });
    });

    it('hides the message and details of server errors', () => {
      const exception = new HttpException(
        { message: 'db password is wrong', host: 'db.internal' },
        500,
      );

      expect(envelopeFor(exception).error).toEqual({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
        details: null,
      });
    });

    it('never leaks a stack trace in production', () => {
      const previousEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const error = new Error('boom');
        const exceptions = [
          error,
          new HttpException({ message: 'bad', stack: error.stack }, 400),
          new HttpException(
            { message: 'bad', details: { cause: { stack: error.stack } } },
            400,
          ),
        ];

        for (const exception of exceptions) {
          const serialized = JSON.stringify(envelopeFor(exception));
          expect(serialized).not.toContain('stack');
          expect(serialized).not.toContain('.spec.ts');
        }
      } finally {
        process.env.NODE_ENV = previousEnv;
      }
    });
  });
});
