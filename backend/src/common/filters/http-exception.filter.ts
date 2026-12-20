import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { ErrorCode, errorCodeForStatus } from './error-codes';

const INTERNAL_ERROR_MESSAGE = 'Internal server error';
const PG_UNIQUE_VIOLATION = '23505';

/** Body fields already represented elsewhere in the envelope or response. */
const NON_DETAIL_FIELDS = new Set([
  'success',
  'statusCode',
  'code',
  'message',
  'error',
  'stack',
]);

export interface ApiErrorEnvelope {
  success: false;
  error: {
    /** Stable machine-readable code; see {@link ErrorCode}. */
    code: string;
    message: string;
    /** Structured context such as validation errors; null when there is none. */
    details: unknown;
  };
  timestamp: string;
}

interface MappedError {
  status: number;
  code: string;
  message: string;
  details: unknown;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, code, message, details } = this.mapException(exception);

    // Stack traces are only ever logged, never sent to the client.
    if (status === (HttpStatus.INTERNAL_SERVER_ERROR as number)) {
      this.logger.error(
        `${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const envelope: ApiErrorEnvelope = {
      success: false,
      error: { code, message, details },
      timestamp: new Date().toISOString(),
    };
    response.status(status).json(envelope);
  }

  private mapException(exception: unknown): MappedError {
    if (exception instanceof HttpException) {
      return this.mapHttpException(exception);
    }

    if (exception instanceof QueryFailedError) {
      const { code } = exception as QueryFailedError & { code?: string };
      if (code === PG_UNIQUE_VIOLATION) {
        return {
          status: HttpStatus.CONFLICT,
          code: ErrorCode.DUPLICATE_RECORD,
          message: 'A record with these details already exists.',
          details: null,
        };
      }
      return this.internalError(ErrorCode.DATABASE_ERROR);
    }

    return this.internalError(ErrorCode.INTERNAL_SERVER_ERROR);
  }

  private mapHttpException(exception: HttpException): MappedError {
    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();

    if (typeof exceptionResponse === 'string') {
      return {
        status,
        code: errorCodeForStatus(status),
        message: this.publicMessage(status, exceptionResponse),
        details: null,
      };
    }

    // Domain exceptions nest their payload under `error`; Nest's built-in
    // ones are flat and use `error` for the reason phrase.
    const outer = exceptionResponse as Record<string, unknown>;
    const body =
      typeof outer.error === 'object' && outer.error !== null
        ? (outer.error as Record<string, unknown>)
        : outer;

    const validationErrors = Array.isArray(body.message) ? body.message : null;
    let message = exception.message;
    if (validationErrors) {
      message = validationErrors.join(', ');
    } else if (typeof body.message === 'string') {
      message = body.message;
    }

    let code: string = errorCodeForStatus(status);
    if (typeof body.code === 'string') {
      code = body.code;
    } else if (validationErrors) {
      code = ErrorCode.VALIDATION_FAILED;
    }

    return {
      status,
      code,
      message: this.publicMessage(status, message),
      // 5xx payloads describe internals, so they are never exposed.
      details:
        status >= 500 ? null : (validationErrors ?? this.extractDetails(body)),
    };
  }

  private internalError(code: ErrorCode): MappedError {
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code,
      message: INTERNAL_ERROR_MESSAGE,
      details: null,
    };
  }

  private publicMessage(status: number, message: string): string {
    return status === (HttpStatus.INTERNAL_SERVER_ERROR as number)
      ? INTERNAL_ERROR_MESSAGE
      : message;
  }

  /**
   * Returns the exception's `details`, or any extra fields on its body, with
   * stack traces removed at every level.
   */
  private extractDetails(body: Record<string, unknown>): unknown {
    const extras = Object.entries(body).filter(
      ([key, value]) => !NON_DETAIL_FIELDS.has(key) && value !== undefined,
    );
    if (extras.length === 0) {
      return null;
    }

    const details: unknown =
      extras.length === 1 && extras[0][0] === 'details'
        ? extras[0][1]
        : Object.fromEntries(extras);

    return JSON.parse(
      JSON.stringify(details, (key, value: unknown) =>
        key === 'stack' ? undefined : value,
      ),
    ) as unknown;
  }
}
