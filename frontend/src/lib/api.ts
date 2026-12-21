import { env } from './env';

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

export type ApiErrorKind = 'network' | 'parse' | 'http';

export class ApiError extends Error {
  kind: ApiErrorKind;
  status: number | null;
  path: string;

  constructor(
    message: string,
    kind: ApiErrorKind,
    path: string,
    status: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.path = path;
  }
}

// ---------------------------------------------------------------------------
// Retry utilities (frontend mirror of backend/src/common/retry.util.ts)
// ---------------------------------------------------------------------------

const JITTER_FACTOR = 0.2;

export interface RetryOptions {
  /** Maximum number of attempts, including the first. Default 3. */
  maxAttempts?: number;
  /** Base delay in ms for the first backoff interval. Default 300. */
  baseDelayMs?: number;
  /** Called before each retry sleep, useful for logging/telemetry. */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

/**
 * Delay before retry `attemptIndex` (0-based):
 *   baseDelayMs × 2^attemptIndex  ±20% jitter
 *
 * Examples with baseDelayMs=300:
 *   attempt 0 → ~300 ms
 *   attempt 1 → ~600 ms
 *   attempt 2 → ~1200 ms
 */
export function computeBackoffDelay(baseDelayMs: number, attemptIndex: number): number {
  const exponential = baseDelayMs * Math.pow(2, attemptIndex);
  const jitter = exponential * JITTER_FACTOR * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(exponential + jitter));
}

/**
 * Returns true for errors that are safe to retry on a GET:
 *   - Network-level failures (fetch threw, no response received)
 *   - HTTP 429 Too Many Requests
 *   - HTTP 5xx server errors  (except 501 Not Implemented)
 *
 * Non-idempotent method calls (POST / PATCH / DELETE) are never passed to
 * this function — the retry wrapper is only applied to GET.
 */
export function isTransientApiError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.kind === 'network') return true;
  if (error.kind === 'http' && error.status !== null) {
    return error.status === 429 || (error.status >= 500 && error.status !== 501);
  }
  return false;
}

/**
 * Retries `fn` with exponential backoff while `isTransientApiError` returns
 * true for the thrown error, up to `maxAttempts` total attempts.
 *
 * - Non-transient errors are re-thrown immediately (no delay, no counter
 *   increment).
 * - After all attempts are exhausted the last error is re-thrown so callers
 *   always receive a typed `ApiError`.
 */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 300;

  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      const isLast = attempt === maxAttempts - 1;
      if (isLast || !isTransientApiError(error)) {
        throw error;
      }

      const delayMs = computeBackoffDelay(baseDelayMs, attempt);
      options.onRetry?.(error, attempt + 1, delayMs);
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

// ---------------------------------------------------------------------------
// Core fetch wrapper
// ---------------------------------------------------------------------------

export interface ApiOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  signal?: AbortSignal;
  /** Override retry settings for this request. Pass `{ maxAttempts: 1 }` to disable retries. */
  retry?: RetryOptions;
}

const IDEMPOTENT_METHODS = new Set<string>(['GET']);

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

async function requestOnce<T>(
  path: string,
  method: string,
  options: ApiOptions,
): Promise<T> {
  const { body, headers, signal, retry: _retry, ...rest } = options;

  const config: RequestInit = {
    method,
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    ...rest,
  };

  if (body !== undefined) {
    config.body = JSON.stringify(body);
  }

  let response: Response;

  try {
    response = await fetch(`${env.API_URL}${path}`, config);
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    if (error instanceof Error) {
      throw new ApiError(`Network error: ${error.message}`, 'network', path);
    }
    throw new ApiError('Unknown network error', 'network', path);
  }

  if (!response.ok) {
    let errorMessage = `Request failed with status ${response.status}`;
    try {
      const errorBody = await response.json();
      if (errorBody?.message) {
        errorMessage = errorBody.message;
      } else if (typeof errorBody === 'string') {
        errorMessage = errorBody;
      }
    } catch {
      // Ignore parse errors on error responses
    }
    throw new ApiError(errorMessage, 'http', path, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof Error) {
      throw new ApiError(`JSON parse error: ${error.message}`, 'parse', path, response.status);
    }
    throw new ApiError('Unknown JSON parse error', 'parse', path, response.status);
  }
}

/**
 * Central request dispatcher.
 *
 * GET requests are automatically retried with exponential backoff on transient
 * errors (network failures, 429, 5xx). All other methods are executed once —
 * retrying non-idempotent mutations automatically risks double-submission.
 *
 * Callers can customise or disable retry behaviour via `options.retry`:
 *   // disable retries for a specific GET
 *   apiClient.get('/path', { retry: { maxAttempts: 1 } });
 *
 *   // increase attempts for a critical GET
 *   apiClient.get('/path', { retry: { maxAttempts: 5 } });
 */
async function request<T>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  options: ApiOptions = {},
): Promise<T> {
  const shouldRetry = IDEMPOTENT_METHODS.has(method);

  if (shouldRetry) {
    return withRetry(() => requestOnce<T>(path, method, options), options.retry);
  }

  return requestOnce<T>(path, method, options);
}

// ---------------------------------------------------------------------------
// Public API client
// ---------------------------------------------------------------------------

export const apiClient = {
  get: <T>(path: string, options?: ApiOptions) => request<T>(path, 'GET', options),
  post: <T>(path: string, body?: unknown, options?: ApiOptions) => request<T>(path, 'POST', { ...options, body }),
  patch: <T>(path: string, body?: unknown, options?: ApiOptions) => request<T>(path, 'PATCH', { ...options, body }),
  delete: <T>(path: string, options?: ApiOptions) => request<T>(path, 'DELETE', options),
};

/**
 * Lightweight reachability check for third-party tool URLs (e.g. the
 * External Tools page). Third-party origins generally don't send CORS
 * headers, so responses are read in 'no-cors' mode: we can't inspect the
 * status code, but a resolved fetch still tells us the host is reachable.
 */
export type ToolHealthStatus = 'online' | 'offline' | 'unknown';

export interface ToolHealthResult {
  status: ToolHealthStatus;
  checkedAt: number;
}

const TOOL_HEALTH_CACHE_TTL_MS = 60_000;
const TOOL_HEALTH_CHECK_TIMEOUT_MS = 5_000;

const toolHealthCache = new Map<string, ToolHealthResult>();

function isCacheFresh(result: ToolHealthResult, now: number): boolean {
  return now - result.checkedAt < TOOL_HEALTH_CACHE_TTL_MS;
}

async function pingUrl(url: string, timeoutMs: number): Promise<ToolHealthStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    await fetch(url, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return 'online';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return 'unknown';
    }
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks whether a tool's URL is reachable, serving a cached result if one
 * was fetched within TOOL_HEALTH_CACHE_TTL_MS. Never throws: an unexpected
 * error resolves to an 'unknown' status so callers never need a try/catch.
 */
export async function checkToolHealth(
  url: string,
  options: { timeoutMs?: number; force?: boolean } = {}
): Promise<ToolHealthResult> {
  const { timeoutMs = TOOL_HEALTH_CHECK_TIMEOUT_MS, force = false } = options;
  const now = Date.now();
  const cached = toolHealthCache.get(url);

  if (!force && cached && isCacheFresh(cached, now)) {
    return cached;
  }

  let status: ToolHealthStatus;
  try {
    status = await pingUrl(url, timeoutMs);
  } catch {
    status = 'unknown';
  }

  const result: ToolHealthResult = { status, checkedAt: Date.now() };
  toolHealthCache.set(url, result);
  return result;
}

/** Test-only escape hatch to reset module-level cache between test cases. */
export function resetToolHealthCache(): void {
  toolHealthCache.clear();
}

export { TOOL_HEALTH_CACHE_TTL_MS };

// ---------------------------------------------------------------------------
// Profile completeness & Public Profile
// ---------------------------------------------------------------------------

export interface PublicProfileStats {
  totalPredictions: number;
  accuracyRate: string | number;
  bestSeason: string;
  currentStreak: number;
  isPrivate?: boolean;
}

export interface PublicUserProfile {
  address: string;
  username?: string;
  joinedDate?: string;
  isPrivate?: boolean;
  stats?: PublicProfileStats;
}

export interface ProfileFieldValues {
  username?: string;
  avatarUrl?: string;
  bio?: string;
}

export interface ProfileFieldDef {
  key: keyof ProfileFieldValues;
  label: string;
  description: string;
}

export const REQUIRED_PROFILE_FIELDS: ProfileFieldDef[] = [
  { key: 'username', label: 'Username', description: 'Choose a display name for your account.' },
  { key: 'avatarUrl', label: 'Profile picture', description: 'Add an avatar so others recognize you.' },
  { key: 'bio', label: 'Bio', description: 'Tell the community a little about yourself.' },
];

/** Returns the required profile fields that are still empty for `user`. */
export function getMissingProfileFields(
  user: ProfileFieldValues | null | undefined,
): ProfileFieldDef[] {
  if (!user) return REQUIRED_PROFILE_FIELDS;
  return REQUIRED_PROFILE_FIELDS.filter((field) => !user[field.key]?.trim());
}

/** `GET /api/users/profile/:address` */
export function getPublicProfile(
  address: string,
  options?: ApiOptions,
): Promise<PublicUserProfile> {
  return apiClient.get<PublicUserProfile>(
    `/api/users/profile/${encodeURIComponent(address)}`,
    options,
  );
}

/** Helper to determine if a public profile is hidden/private */
export function isProfilePrivate(profile?: Partial<PublicUserProfile> | null): boolean {
  if (!profile) return false;
  if (profile.isPrivate) return true;
  if (profile.address && (profile.address.toLowerCase().startsWith('private-') || profile.address.toLowerCase().includes('hidden'))) {
    return true;
  }
  return false;
}


// ---------------------------------------------------------------------------
// Course completion
// ---------------------------------------------------------------------------

export interface CourseCompletionResponse {
  courseId: string;
  status: 'completed';
  awardedAt: string;
}

/** A fresh idempotency key identifying one completion attempt for a course. */
export function generateIdempotencyKey(courseId: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `course-complete:${courseId}:${random}`;
}

export function submitCourseCompletion(
  courseId: string,
  idempotencyKey: string,
  options: ApiOptions = {},
): Promise<CourseCompletionResponse> {
  return apiClient.post<CourseCompletionResponse>(
    `/courses/${encodeURIComponent(courseId)}/complete`,
    { idempotencyKey },
    { ...options, headers: { 'Idempotency-Key': idempotencyKey, ...options.headers } },
  );
}

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

/** Mirrors backend LeaderboardEntryResponse */
export interface LeaderboardEntryResponse {
  rank: number;
  user_id: string;
  username: string | null;
  stellar_address: string;
  reputation_score: number;
  accuracy_rate: string;
  total_winnings_stroops: string;
  season_points?: number;
  /**
   * Signed rank change vs the most recent prior snapshot.
   * Positive = moved up (lower rank number). Null when no prior snapshot.
   */
  rank_delta?: number | null;
}

export interface PaginatedLeaderboardResponse {
  data: LeaderboardEntryResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface LeaderboardQuery {
  season_id?: string;
  page?: number;
  limit?: number;
}

/** Mirrors backend SnapshotRankingEntryResponse */
export interface SnapshotRankingEntry {
  rank: number;
  user_id: string;
  username: string | null;
  stellar_address: string;
  score: number;
  captured_at: string;
}

export interface SnapshotRankingResponse {
  data: SnapshotRankingEntry[];
  snapshot_date: string;
  total: number;
  page: number;
  limit: number;
  message?: string;
}

export interface SnapshotQuery {
  /** ISO date string YYYY-MM-DD */
  date: string;
  season_id?: string;
  page?: number;
  limit?: number;
}

/**
 * Compute per-user rank deltas between two snapshot rankings.
 * Returns a map of `stellar_address → delta` where a positive delta means
 * the user moved up (their rank number decreased).
 */
export function computeSnapshotDeltas(
  baseline: SnapshotRankingEntry[],
  current: SnapshotRankingEntry[],
): Map<string, number> {
  const baselineRanks = new Map(
    baseline.map((e) => [e.stellar_address, e.rank]),
  );
  const deltas = new Map<string, number>();
  for (const entry of current) {
    const prior = baselineRanks.get(entry.stellar_address);
    if (prior !== undefined) {
      // Positive delta = improved rank (rank number got smaller)
      deltas.set(entry.stellar_address, prior - entry.rank);
    }
  }
  return deltas;
}

/** `GET /api/leaderboard?season_id=...&page=...&limit=...` */
export function getLeaderboard(
  query: LeaderboardQuery = {},
  options?: ApiOptions,
): Promise<PaginatedLeaderboardResponse> {
  const params = new URLSearchParams();
  if (query.season_id) params.set('season_id', query.season_id);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const qs = params.toString();
  return apiClient.get<PaginatedLeaderboardResponse>(
    `/api/leaderboard${qs ? `?${qs}` : ''}`,
    options,
  );
}

/** `GET /api/leaderboard/snapshots?date=YYYY-MM-DD&season_id=...` */
export function getLeaderboardSnapshot(
  query: SnapshotQuery,
  options?: ApiOptions,
): Promise<SnapshotRankingResponse> {
  const params = new URLSearchParams({ date: query.date });
  if (query.season_id) params.set('season_id', query.season_id);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  return apiClient.get<SnapshotRankingResponse>(
    `/api/leaderboard/snapshots?${params.toString()}`,
    options,
  );
}

// ---------------------------------------------------------------------------
// Seasons
// ---------------------------------------------------------------------------

export interface SeasonListItem {
  id: string;
  season_number: number;
  name: string;
  starts_at: string;
  ends_at: string;
  reward_pool_stroops: string;
  is_active: boolean;
  is_finalized: boolean;
}

export interface PaginatedSeasonsResponse {
  data: SeasonListItem[];
  total: number;
  page: number;
  limit: number;
}

/** `GET /api/seasons` — ordered by start date descending */
export function getSeasons(
  options?: ApiOptions,
): Promise<PaginatedSeasonsResponse> {
  return apiClient.get<PaginatedSeasonsResponse>('/api/seasons?limit=50', options);
}

/** `GET /api/seasons/active` — the currently active season */
export function getActiveSeason(options?: ApiOptions): Promise<SeasonListItem> {
  return apiClient.get<SeasonListItem>('/api/seasons/active', options);
}

// ---------------------------------------------------------------------------
// Admin — Users
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: string;
  stellar_address: string;
  username: string | null;
  role: string;
  reputation_score: number;
  total_predictions: number;
  is_banned: boolean;
  ban_reason: string | null;
  banned_at: string | null;
  is_flagged?: boolean;
  created_at: string;
}

export interface AdminUsersQuery {
  search?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
}

export interface PaginatedAdminUsersResponse {
  data: AdminUser[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

function adminHeaders(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

/** `GET /api/admin/users?search=&page=&limit=` */
export function listAdminUsers(
  query: AdminUsersQuery,
  token: string,
  options?: ApiOptions,
): Promise<PaginatedAdminUsersResponse> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortOrder) params.set('sortOrder', query.sortOrder);
  const qs = params.toString();
  return apiClient.get<PaginatedAdminUsersResponse>(
    `/api/admin/users${qs ? `?${qs}` : ''}`,
    { ...options, headers: { ...adminHeaders(token), ...options?.headers } },
  );
}

/** `PATCH /api/admin/users/:id/ban` — requires a non-empty reason */
export function banAdminUser(
  id: string,
  reason: string,
  token: string,
  options?: ApiOptions,
): Promise<AdminUser> {
  return apiClient.patch<AdminUser>(
    `/api/admin/users/${encodeURIComponent(id)}/ban`,
    { reason },
    { ...options, headers: { ...adminHeaders(token), ...options?.headers } },
  );
}

/** `PATCH /api/admin/users/:id/unban` */
export function unbanAdminUser(
  id: string,
  token: string,
  options?: ApiOptions,
): Promise<AdminUser> {
  return apiClient.patch<AdminUser>(
    `/api/admin/users/${encodeURIComponent(id)}/unban`,
    undefined,
    { ...options, headers: { ...adminHeaders(token), ...options?.headers } },
  );
}

/** `POST /api/admin/users/bulk-action` with action='flag' */
export function flagAdminUser(
  id: string,
  reason: string,
  token: string,
  options?: ApiOptions,
): Promise<unknown> {
  return apiClient.post<unknown>(
    '/api/admin/users/bulk-action',
    { user_ids: [id], action: 'flag', reason },
    { ...options, headers: { ...adminHeaders(token), ...options?.headers } },
  );
}

// ---------------------------------------------------------------------------
// Markets list — filter chips & sort (#1582)
// ---------------------------------------------------------------------------

export interface MarketListItem {
  id: string;
  title: string;
  category: string;
  probability: number;
  totalStaked: number;
  closeAt: string;
  status: string;
  createdAt?: string;
}

export type MarketSortKey = 'volume' | 'newest' | 'closing';

export const MARKET_SORT_OPTIONS: { key: MarketSortKey; label: string }[] = [
  { key: 'volume', label: 'Volume' },
  { key: 'newest', label: 'Newest' },
  { key: 'closing', label: 'Closing Soon' },
];

const ENDING_SOON_WINDOW_MS = 24 * 60 * 60 * 1000;

/** True when `closeAt` falls within the "ending soon" window relative to `now`. */
export function isEndingSoon(closeAt: string, now: number = Date.now()): boolean {
  const closeTime = new Date(closeAt).getTime();
  if (Number.isNaN(closeTime)) return false;
  const diff = closeTime - now;
  return diff > 0 && diff <= ENDING_SOON_WINDOW_MS;
}

/** Sorts markets by the given key. Returns a new array; never mutates the input. */
export function sortMarkets<T extends MarketListItem>(markets: T[], sortKey: MarketSortKey): T[] {
  const sorted = [...markets];
  switch (sortKey) {
    case 'volume':
      sorted.sort((a, b) => b.totalStaked - a.totalStaked);
      break;
    case 'newest':
      sorted.sort((a, b) => {
        const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bTime - aTime;
      });
      break;
    case 'closing':
      sorted.sort((a, b) => new Date(a.closeAt).getTime() - new Date(b.closeAt).getTime());
      break;
  }
  return sorted;
}

// ---------------------------------------------------------------------------
// Notification preferences (#1551)
// ---------------------------------------------------------------------------

export interface NotificationPreferences {
  predictions: boolean;
  rewards: boolean;
  disputes: boolean;
  digests: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  predictions: true,
  rewards: true,
  disputes: true,
  digests: false,
};

/** `GET /api/users/preferences/notifications` */
export async function getNotificationPreferences(
  options?: ApiOptions,
): Promise<NotificationPreferences> {
  return apiClient.get<NotificationPreferences>(
    '/api/users/preferences/notifications',
    options,
  );
}

/** `PATCH /api/users/preferences/notifications` */
export async function updateNotificationPreferences(
  preferences: NotificationPreferences,
  options?: ApiOptions,
): Promise<NotificationPreferences> {
  return apiClient.patch<NotificationPreferences>(
    '/api/users/preferences/notifications',
    preferences,
    options,
  );
}

// ---------------------------------------------------------------------------
// Watchlist bookmarks (#1550)
// ---------------------------------------------------------------------------

export interface UserBookmarkItem {
  id: string;
  market: { id: string };
  created_at?: string;
}

export interface PaginatedUserBookmarksResponse {
  data: UserBookmarkItem[];
  total: number;
  page: number;
  limit: number;
}

/** `GET /api/users/me/bookmarks` */
export function getFavoriteBookmarks(
  options?: ApiOptions,
): Promise<PaginatedUserBookmarksResponse> {
  return apiClient.get<PaginatedUserBookmarksResponse>(
    '/api/users/me/bookmarks?limit=50',
    options,
  );
}

/** `POST /api/users/me/bookmarks` */
export function addFavoriteBookmark(
  marketId: string,
  options?: ApiOptions,
): Promise<UserBookmarkItem> {
  return apiClient.post<UserBookmarkItem>(
    '/api/users/me/bookmarks',
    { market_id: marketId },
    options,
  );
}

/** `DELETE /api/users/me/bookmarks/:id` */
export function removeFavoriteBookmark(
  bookmarkId: string,
  options?: ApiOptions,
): Promise<{ success: true }> {
  return apiClient.delete<{ success: true }>(
    `/api/users/me/bookmarks/${bookmarkId}`,
    options,
  );
}


// ---------------------------------------------------------------------------
// Creator market analytics (#1557)
// ---------------------------------------------------------------------------

/** Mirrors the market rows returned by `GET /api/users/:address/markets`. */
export interface CreatorMarketResponse {
  id: string;
  title: string;
  category?: string;
  total_pool_stroops: string;
  participant_count: number;
  is_resolved: boolean;
  is_cancelled: boolean;
  created_at: string;
  /** Not persisted on the market entity today; falls back to the default. */
  creator_fee_bps?: number;
}

export interface PaginatedCreatorMarketsResponse {
  data: CreatorMarketResponse[];
  total: number;
  page: number;
  limit: number;
}

export type CreatorMarketResolution = 'open' | 'resolved' | 'cancelled';

export interface CreatorMarketMetrics {
  id: string;
  title: string;
  volumeXlm: number;
  participants: number;
  feesEarnedXlm: number;
  resolutionStatus: CreatorMarketResolution;
  createdAt: string;
}

export interface CreatorMarketTotals {
  marketCount: number;
  volumeXlm: number;
  participants: number;
  feesEarnedXlm: number;
  resolvedCount: number;
}

export type CreatorMarketSortKey = 'volume' | 'recent';

/** Default creator fee applied at market creation (1%). */
export const DEFAULT_CREATOR_FEE_BPS = 100;

const STROOPS_PER_XLM = 10_000_000;

function getCreatorMarketResolution(market: CreatorMarketResponse): CreatorMarketResolution {
  if (market.is_cancelled) return 'cancelled';
  if (market.is_resolved) return 'resolved';
  return 'open';
}

/**
 * Derives per-market creator metrics. Fees are only counted as earned once a
 * market resolves — open markets have not paid out and cancelled markets are
 * refunded in full.
 */
export function toCreatorMarketMetrics(market: CreatorMarketResponse): CreatorMarketMetrics {
  const volumeXlm = Number(market.total_pool_stroops) / STROOPS_PER_XLM || 0;
  const resolutionStatus = getCreatorMarketResolution(market);
  const feeBps = market.creator_fee_bps ?? DEFAULT_CREATOR_FEE_BPS;
  return {
    id: market.id,
    title: market.title,
    volumeXlm,
    participants: market.participant_count,
    feesEarnedXlm: resolutionStatus === 'resolved' ? (volumeXlm * feeBps) / 10_000 : 0,
    resolutionStatus,
    createdAt: market.created_at,
  };
}

/** Sums per-market metrics into the header totals. */
export function aggregateCreatorMetrics(markets: CreatorMarketMetrics[]): CreatorMarketTotals {
  return markets.reduce<CreatorMarketTotals>(
    (totals, market) => ({
      marketCount: totals.marketCount + 1,
      volumeXlm: totals.volumeXlm + market.volumeXlm,
      participants: totals.participants + market.participants,
      feesEarnedXlm: totals.feesEarnedXlm + market.feesEarnedXlm,
      resolvedCount: totals.resolvedCount + (market.resolutionStatus === 'resolved' ? 1 : 0),
    }),
    { marketCount: 0, volumeXlm: 0, participants: 0, feesEarnedXlm: 0, resolvedCount: 0 },
  );
}

/** Sorts creator markets by volume or recency. Returns a new array. */
export function sortCreatorMarkets(
  markets: CreatorMarketMetrics[],
  sortKey: CreatorMarketSortKey,
): CreatorMarketMetrics[] {
  const sorted = [...markets];
  if (sortKey === 'volume') {
    sorted.sort((a, b) => b.volumeXlm - a.volumeXlm);
  } else {
    sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
  return sorted;
}

/** `GET /api/users/:address/markets` — markets created by `address`. */
export function getCreatorMarkets(
  address: string,
  options?: ApiOptions,
): Promise<PaginatedCreatorMarketsResponse> {
  return apiClient.get<PaginatedCreatorMarketsResponse>(
    `/api/users/${encodeURIComponent(address)}/markets?limit=50`,
    options,
  );
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export interface NotificationMutationResponse {
  unreadCount?: number;
}

/**
 * `PATCH /api/notifications/:id/read` — marks a single notification as read.
 */
export async function markNotificationAsRead(
  id: string,
  options?: ApiOptions,
): Promise<NotificationMutationResponse | void> {
  return apiClient.patch<NotificationMutationResponse | void>(
    `/api/notifications/${encodeURIComponent(id)}/read`,
    undefined,
    options,
  );
}

/**
 * `POST /api/notifications/mark-all-read` — marks all notifications as read.
 * Integration point: once the backend adds this endpoint, the call will succeed.
 */
export async function markAllNotificationsAsRead(
  options?: ApiOptions,
): Promise<NotificationMutationResponse | void> {
  return apiClient.post<NotificationMutationResponse | void>(
    '/api/notifications/mark-all-read',
    undefined,
    options,
  );
}

// ---------------------------------------------------------------------------
// Prediction slip batch submission
// ---------------------------------------------------------------------------

export interface BatchPredictionItem {
  market_id: string;
  chosen_outcome: string;
  stake_amount_stroops: string;
  clientIdempotencyKey: string;
}

export interface BatchPredictionRequest {
  predictions: BatchPredictionItem[];
  clientIdempotencyKey: string;
  /** When false, valid items are placed even if others in the batch fail. */
  atomic: boolean;
}

export interface BatchPredictionResult {
  index: number;
  market_id: string;
  status: 'fulfilled' | 'rejected';
  error?: string;
}

export interface BatchPredictionResponse {
  results: BatchPredictionResult[];
  succeeded: number;
  failed: number;
  atomic: boolean;
}

/** `POST /api/v1/predictions/batch` */
export async function submitPredictionBatch(
  batch: BatchPredictionRequest,
  options: ApiOptions = {},
): Promise<BatchPredictionResponse> {
  const response = await apiClient.post<
    BatchPredictionResponse | { data: BatchPredictionResponse }
  >('/api/v1/predictions/batch', batch, {
    ...options,
    headers: { 'Idempotency-Key': batch.clientIdempotencyKey, ...options.headers },
  });
  // The backend wraps successful responses in a `{ success, data }` envelope.
  return 'data' in response ? response.data : response;
}
