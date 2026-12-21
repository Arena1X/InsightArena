/**
 * Evaluates an `If-None-Match` request header against the current ETag.
 * Supports `*`, comma-separated lists and weak validators; per RFC 9110 the
 * header uses weak comparison, so a `W/` prefix is ignored.
 */
export function matchesIfNoneMatch(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch) {
    return false;
  }

  if (ifNoneMatch.trim() === '*') {
    return true;
  }

  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim().replace(/^W\//, '') === etag);
}
