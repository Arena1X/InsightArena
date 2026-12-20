import { BadRequestException } from '@nestjs/common';

/** How long an issued cursor stays usable. */
export const MARKET_CURSOR_TTL_MS = 24 * 60 * 60 * 1000;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres `timestamp` text output, e.g. `2026-11-20 10:00:00.123456`. */
const TIMESTAMP_REGEX = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d{1,6})?$/;

/** Position of the last row of a page in (created_at, id) order. */
export interface MarketCursorPosition {
  /**
   * created_at exactly as Postgres prints it. Kept as text because a JS Date
   * drops the microseconds, which would skip rows sharing a millisecond.
   */
  createdAt: string;
  id: string;
}

interface MarketCursorPayload extends MarketCursorPosition {
  issuedAt: number;
}

/** Encodes a page position as an opaque, URL-safe cursor. */
export function encodeMarketCursor(position: MarketCursorPosition): string {
  const payload: MarketCursorPayload = {
    createdAt: position.createdAt,
    id: position.id,
    issuedAt: Date.now(),
  };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

/**
 * Decodes a cursor produced by `encodeMarketCursor`.
 * Throws BadRequestException (400) when it is malformed or expired.
 */
export function decodeMarketCursor(cursor: string): MarketCursorPosition {
  const payload = parsePayload(cursor);

  if (!payload) {
    throw new BadRequestException(
      'Invalid cursor. Restart pagination without a cursor.',
    );
  }

  if (Date.now() - payload.issuedAt > MARKET_CURSOR_TTL_MS) {
    throw new BadRequestException(
      'Cursor has expired. Restart pagination without a cursor.',
    );
  }

  return { createdAt: payload.createdAt, id: payload.id };
}

function parsePayload(cursor: unknown): MarketCursorPayload | null {
  if (typeof cursor !== 'string') {
    return null;
  }

  let payload: Partial<MarketCursorPayload> | null;
  try {
    payload = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<MarketCursorPayload> | null;
  } catch {
    return null;
  }

  if (
    !payload ||
    typeof payload.issuedAt !== 'number' ||
    typeof payload.id !== 'string' ||
    !UUID_REGEX.test(payload.id) ||
    typeof payload.createdAt !== 'string' ||
    !isValidTimestamp(payload.createdAt)
  ) {
    return null;
  }

  return payload as MarketCursorPayload;
}

/** Rejects impossible dates here so they surface as a 400, not a DB error. */
function isValidTimestamp(value: string): boolean {
  const match = TIMESTAMP_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const [, date, time] = match;
  const parsed = new Date(`${date}T${time}Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().startsWith(`${date}T${time}`)
  );
}
