import {
  HttpException,
  Injectable,
  NestMiddleware,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import {
  BodySizeOverride,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  parseBodySize,
  parseBodySizeOverrides,
  resolveBodySizeLimit,
} from '../body-size-limit.util';

/**
 * Enforces the request body size limit and parses JSON/urlencoded bodies.
 *
 * Replaces Nest's built-in body parser (the app is created with
 * `bodyParser: false`), which runs before any module middleware and only
 * supports one limit for all routes. A declared Content-Length over the limit
 * is rejected before the body is read; bodies without one are cut off by the
 * parser as soon as they exceed the limit, before they are parsed.
 */
@Injectable()
export class BodySizeLimitMiddleware implements NestMiddleware {
  private readonly defaultLimitBytes: number;
  private readonly overrides: BodySizeOverride[];
  private readonly parsersByLimit = new Map<number, RequestHandler[]>();

  constructor(configService: ConfigService) {
    this.defaultLimitBytes = parseBodySize(
      String(
        configService.get<string>('MAX_REQUEST_BODY_SIZE') ||
          DEFAULT_MAX_REQUEST_BODY_SIZE,
      ),
    );
    this.overrides = parseBodySizeOverrides(
      configService.get<string>('REQUEST_BODY_SIZE_OVERRIDES') || '',
    );
  }

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const limitBytes = resolveBodySizeLimit(
      req.method,
      req.originalUrl,
      this.overrides,
      this.defaultLimitBytes,
    );

    if (Number(req.headers['content-length'] ?? 0) > limitBytes) {
      throw this.payloadTooLarge(limitBytes);
    }

    // Already parsed when the app was created with Nest's own body parser.
    if (req.body === undefined) {
      for (const parser of this.getParsers(limitBytes)) {
        await this.runParser(parser, req, res, limitBytes);
      }
    }

    next();
  }

  private getParsers(limitBytes: number): RequestHandler[] {
    let parsers = this.parsersByLimit.get(limitBytes);
    if (!parsers) {
      const options = { limit: limitBytes, verify: captureRawBody };
      parsers = [json(options), urlencoded({ ...options, extended: true })];
      this.parsersByLimit.set(limitBytes, parsers);
    }
    return parsers;
  }

  private runParser(
    parser: RequestHandler,
    req: Request,
    res: Response,
    limitBytes: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      void parser(req, res, (error?: unknown) => {
        if (error) {
          reject(this.toHttpException(error, limitBytes));
        } else {
          resolve();
        }
      });
    });
  }

  /** Parser errors carry a 4xx `status` but are not Nest HttpExceptions. */
  private toHttpException(error: unknown, limitBytes: number): Error {
    const { status, message } = error as Error & { status?: number };
    if (status === 413) {
      return this.payloadTooLarge(limitBytes);
    }
    return status !== undefined && status >= 400 && status < 500
      ? new HttpException(message, status)
      : (error as Error);
  }

  private payloadTooLarge(limitBytes: number): PayloadTooLargeException {
    return new PayloadTooLargeException({
      message: `Request body exceeds the limit of ${limitBytes} bytes`,
      details: { limitBytes },
    });
  }
}

/** Keeps the unparsed body, which webhook signature verification needs. */
function captureRawBody(
  req: IncomingMessage,
  _res: unknown,
  buffer: Buffer,
): void {
  (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buffer;
}
