/** Applied when MAX_REQUEST_BODY_SIZE is unset. Matches the Express default. */
export const DEFAULT_MAX_REQUEST_BODY_SIZE = '100kb';

const SIZE_PATTERN = /^(\d+)\s*(b|kb|mb)?$/i;
const OVERRIDE_PATTERN = /^(?:([A-Za-z]+)\s+)?(\/\S*)\s*=\s*(.+)$/;
const UNIT_BYTES = { b: 1, kb: 1024, mb: 1024 * 1024 } as const;

export interface BodySizeOverride {
  /** Upper-case HTTP method; undefined matches every method. */
  method?: string;
  /** Lower-case path segments; `:name` matches one segment. */
  segments: string[];
  /** True when the pattern ended in `/*` and matches everything below it. */
  isPrefix: boolean;
  limitBytes: number;
}

/** Parses `512`, `512b`, `100kb` or `5mb` into bytes. */
export function parseBodySize(value: string): number {
  const match = SIZE_PATTERN.exec(value.trim());
  const bytes = match
    ? Number(match[1]) *
      UNIT_BYTES[(match[2] ?? 'b').toLowerCase() as keyof typeof UNIT_BYTES]
    : 0;

  if (bytes <= 0) {
    throw new Error(
      `Invalid body size "${value}": expected a positive size such as 512, 100kb or 5mb`,
    );
  }
  return bytes;
}

/**
 * Parses REQUEST_BODY_SIZE_OVERRIDES, a comma-separated list of
 * `[METHOD ]/path=size` entries. Paths omit the `/api/v1` prefix.
 */
export function parseBodySizeOverrides(value: string): BodySizeOverride[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const match = OVERRIDE_PATTERN.exec(entry);
      if (!match) {
        throw new Error(
          `Invalid body size override "${entry}": expected "[METHOD ]/path=size"`,
        );
      }

      const segments = toSegments(match[2]);
      const isPrefix = segments[segments.length - 1] === '*';
      return {
        method: match[1]?.toUpperCase(),
        segments: isPrefix ? segments.slice(0, -1) : segments,
        isPrefix,
        limitBytes: parseBodySize(match[3]),
      };
    });
}

/** Returns the limit of the first matching override, or the default limit. */
export function resolveBodySizeLimit(
  method: string,
  url: string,
  overrides: BodySizeOverride[],
  defaultLimitBytes: number,
): number {
  const segments = toSegments(
    url.split('?')[0].replace(/^\/api(?=\/|$)(?:\/v\d+(?=\/|$))?/i, ''),
  );

  const override = overrides.find(
    (candidate) =>
      (!candidate.method || candidate.method === method.toUpperCase()) &&
      (candidate.isPrefix
        ? segments.length >= candidate.segments.length
        : segments.length === candidate.segments.length) &&
      candidate.segments.every(
        (segment, index) =>
          segment.startsWith(':') || segment === segments[index],
      ),
  );

  return override?.limitBytes ?? defaultLimitBytes;
}

function toSegments(path: string): string[] {
  return path.toLowerCase().split('/').filter(Boolean);
}
