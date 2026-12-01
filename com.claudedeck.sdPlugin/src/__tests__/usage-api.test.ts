/**
 * Unit tests for usage-api.ts
 *
 * The global `fetch` and the `./credentials` module are mocked.
 * Module-level state is reset before every test via _resetStateForTesting().
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── mocks ─────────────────────────────────────────────────────────────────────

vi.mock('@elgato/streamdeck', () => ({
  default: {
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  },
}));

// vi.mock factories are hoisted before variable declarations, so we must use
// vi.hoisted() to initialise any variables referenced inside a factory.
const mockReadCredentials = vi.hoisted(() => vi.fn());
vi.mock('../credentials', () => ({
  readCredentials: mockReadCredentials,
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ── imports ───────────────────────────────────────────────────────────────────

import {
  fetchUsage,
  invalidateCache,
  parseUtilization,
  parseResetsAt,
  _resetStateForTesting,
  nextMonthStartUtc,
} from '../usage-api';

// ── test helpers ──────────────────────────────────────────────────────────────

const VALID_CREDS = { accessToken: 'test-access-token', expiresAt: Date.now() + 3_600_000 };

/** Builds a minimal successful fetch Response with JSON body. */
function okResponse(body: object): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

/** Builds a minimal failed fetch Response. */
function errorResponse(status: number, retryAfter?: string): Response {
  return {
    ok: false,
    status,
    statusText: 'Error',
    headers: { get: (h: string) => (h === 'retry-after' ? (retryAfter ?? null) : null) },
    json: () => Promise.resolve({}),
  } as unknown as Response;
}

const TYPICAL_BODY = {
  five_hour: { utilization: 42, resets_at: '2099-01-01T18:00:00Z' },
  seven_day: { utilization: 15, resets_at: '2099-01-08T00:00:00Z' },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.clearAllMocks();
  _resetStateForTesting();
  mockReadCredentials.mockResolvedValue(VALID_CREDS);
  mockFetch.mockResolvedValue(okResponse(TYPICAL_BODY));
});

afterEach(() => {
  vi.useRealTimers();
});

// ── parseUtilization ──────────────────────────────────────────────────────────

describe('extra_usage credits', () => {
  it('parses utilization when enabled', async () => {
    mockFetch.mockResolvedValue(
      okResponse({ ...TYPICAL_BODY, extra_usage: { is_enabled: true, utilization: 96.65 } }),
    );
    expect((await fetchUsage())?.creditsPercent).toBe(96.65);
  });

  it('computes 0% from used_credits when utilization is null (start of month)', async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        ...TYPICAL_BODY,
        extra_usage: { is_enabled: true, utilization: null, used_credits: 0, monthly_limit: 14000 },
      }),
    );
    expect((await fetchUsage())?.creditsPercent).toBe(0);
  });

  it('returns null when disabled or missing', async () => {
    mockFetch.mockResolvedValue(
      okResponse({ ...TYPICAL_BODY, extra_usage: { is_enabled: false, utilization: 10 } }),
    );
    expect((await fetchUsage())?.creditsPercent).toBeNull();
    _resetStateForTesting();
    mockFetch.mockResolvedValue(okResponse(TYPICAL_BODY));
    expect((await fetchUsage())?.creditsPercent).toBeNull();
  });

  it('nextMonthStartUtc rolls over the year', () => {
    expect(nextMonthStartUtc(new Date('2026-12-15T10:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
    expect(nextMonthStartUtc(new Date('2026-11-26T10:00:00Z'))).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('parseUtilization', () => {
  it('returns null for null', () => expect(parseUtilization(null)).toBeNull());
  it('returns null for undefined', () => expect(parseUtilization(undefined)).toBeNull());
  it('returns null for a string', () => expect(parseUtilization('0.5')).toBeNull());
  it('returns null for an array', () => expect(parseUtilization([0.5])).toBeNull());

  it('returns the number when passed a bare number', () => {
    expect(parseUtilization(0.5)).toBe(0.5);
    expect(parseUtilization(0)).toBe(0);
    expect(parseUtilization(100)).toBe(100);
  });

  it('reads the "utilization" key', () =>
    expect(parseUtilization({ utilization: 0.42 })).toBe(0.42));
  it('reads the "percentage" key', () => expect(parseUtilization({ percentage: 0.8 })).toBe(0.8));
  it('reads the "percent" key', () => expect(parseUtilization({ percent: 0.6 })).toBe(0.6));
  it('reads the "usage" key', () => expect(parseUtilization({ usage: 0.3 })).toBe(0.3));

  it('returns null when no recognised key is present', () => {
    expect(parseUtilization({ other: 0.5 })).toBeNull();
  });

  it('returns null when the value is not a number', () => {
    expect(parseUtilization({ utilization: 'high' })).toBeNull();
  });
});

// ── parseResetsAt ─────────────────────────────────────────────────────────────

describe('parseResetsAt', () => {
  it('returns null for null', () => expect(parseResetsAt(null)).toBeNull());
  it('returns null for undefined', () => expect(parseResetsAt(undefined)).toBeNull());
  it('returns null for a plain string', () => expect(parseResetsAt('2026-01-01')).toBeNull());
  it('returns null for a number', () => expect(parseResetsAt(12345)).toBeNull());

  it('reads the "resets_at" key', () =>
    expect(parseResetsAt({ resets_at: '2026-01-01T00:00:00Z' })).toBe('2026-01-01T00:00:00Z'));
  it('reads the "resetsAt" key', () =>
    expect(parseResetsAt({ resetsAt: '2026-01-01T00:00:00Z' })).toBe('2026-01-01T00:00:00Z'));
  it('reads the "reset_at" key', () =>
    expect(parseResetsAt({ reset_at: '2026-01-01T00:00:00Z' })).toBe('2026-01-01T00:00:00Z'));
  it('reads the "expires_at" key', () =>
    expect(parseResetsAt({ expires_at: '2026-01-01T00:00:00Z' })).toBe('2026-01-01T00:00:00Z'));

  it('returns null when no recognised key is present', () => {
    expect(parseResetsAt({ other: '2026-01-01T00:00:00Z' })).toBeNull();
  });

  it('returns null when the value is not a string', () => {
    expect(parseResetsAt({ resets_at: 1234567890 })).toBeNull();
  });
});

// ── fetchUsage — happy path ───────────────────────────────────────────────────

describe('fetchUsage — happy path', () => {
  it('passes through utilization values as-is (API returns percentages directly)', async () => {
    const data = await fetchUsage();
    expect(data?.fiveHourPercent).toBe(42);
    expect(data?.sevenDayPercent).toBe(15);
  });

  it('handles integer percentage values like the real API (e.g. utilization: 1 → 1%)', async () => {
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { utilization: 1, resets_at: '2099-01-01T18:00:00Z' },
        seven_day: { utilization: 8, resets_at: '2099-01-08T00:00:00Z' },
      }),
    );
    const data = await fetchUsage();
    // utilization:1 must be 1%, NOT 100%
    expect(data?.fiveHourPercent).toBe(1);
    expect(data?.sevenDayPercent).toBe(8);
  });

  it('nulls out fiveHourPercent when the 5h block has already reset (resets_at in past)', async () => {
    const pastTs = new Date(Date.now() - 60_000).toISOString();
    const futureTs = new Date(Date.now() + 3_600_000).toISOString();
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { utilization: 100, resets_at: pastTs },
        seven_day: { utilization: 42, resets_at: futureTs },
      }),
    );
    const data = await fetchUsage();
    expect(data?.fiveHourPercent).toBeNull();
    expect(data?.sevenDayPercent).toBe(42);
  });

  it('nulls out sevenDayPercent when the 7d block has already reset (resets_at in past)', async () => {
    const futureTs = new Date(Date.now() + 3_600_000).toISOString();
    const pastTs = new Date(Date.now() - 60_000).toISOString();
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { utilization: 30, resets_at: futureTs },
        seven_day: { utilization: 90, resets_at: pastTs },
      }),
    );
    const data = await fetchUsage();
    expect(data?.fiveHourPercent).toBe(30);
    expect(data?.sevenDayPercent).toBeNull();
  });

  it('sets inferredBillingType to "subscription" when rate-limit fields are present', async () => {
    expect((await fetchUsage())?.inferredBillingType).toBe('subscription');
  });

  it('sets inferredBillingType to "api" when rate-limit fields are absent', async () => {
    mockFetch.mockResolvedValueOnce(okResponse({}));
    expect((await fetchUsage())?.inferredBillingType).toBe('api');
  });

  it('parses resets_at timestamps', async () => {
    const data = await fetchUsage();
    expect(data?.fiveHourResetsAt).toBe('2099-01-01T18:00:00Z');
    expect(data?.sevenDayResetsAt).toBe('2099-01-08T00:00:00Z');
  });

  it('tolerates alternative field names (resetsAt, percentage)', async () => {
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { percentage: 55, resetsAt: '2099-06-01T00:00:00Z' },
        seven_day: { percent: 20, reset_at: '2099-06-08T00:00:00Z' },
      }),
    );
    const data = await fetchUsage();
    expect(data?.fiveHourPercent).toBe(55);
    expect(data?.fiveHourResetsAt).toBe('2099-06-01T00:00:00Z');
    expect(data?.sevenDayPercent).toBe(20);
    expect(data?.sevenDayResetsAt).toBe('2099-06-08T00:00:00Z');
  });

  it('sets fiveHourPercent and sevenDayPercent to null when objects have no utilization', async () => {
    mockFetch.mockResolvedValueOnce(
      okResponse({ five_hour: { resets_at: '2026-01-01T00:00:00Z' }, seven_day: {} }),
    );
    const data = await fetchUsage();
    expect(data?.fiveHourPercent).toBeNull();
    expect(data?.sevenDayPercent).toBeNull();
  });
});

// ── fetchUsage — error handling ───────────────────────────────────────────────

describe('fetchUsage — error handling', () => {
  it('returns null when no credentials are available', async () => {
    mockReadCredentials.mockResolvedValueOnce(null);
    expect(await fetchUsage()).toBeNull();
  });

  it('returns null on HTTP 401', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(401));
    expect(await fetchUsage()).toBeNull();
  });

  it('returns null on HTTP 403', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(403));
    expect(await fetchUsage()).toBeNull();
  });

  it('returns null on HTTP 429 (rate limited)', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(429, '60'));
    expect(await fetchUsage()).toBeNull();
  });

  it('returns null on generic server error (5xx)', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(500));
    expect(await fetchUsage()).toBeNull();
  });

  it('returns null on network error (fetch throws)', async () => {
    mockFetch.mockRejectedValueOnce(new Error('network timeout'));
    expect(await fetchUsage()).toBeNull();
  });

  it('returns stale cache on error when cache is populated', async () => {
    // First call succeeds and populates cache
    const first = await fetchUsage();
    expect(first).not.toBeNull();

    // Key press after the minimum refresh age forces a fetch, but keeps the data
    vi.setSystemTime(Date.now() + 31_000);
    invalidateCache();

    // Second call fails → last good data is returned, not null
    mockFetch.mockRejectedValueOnce(new Error('network timeout'));
    expect(await fetchUsage()).toEqual(first);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});

// ── fetchUsage — caching ──────────────────────────────────────────────────────

describe('fetchUsage — caching', () => {
  it('returns cached data on the second call without a new fetch', async () => {
    await fetchUsage();
    await fetchUsage();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('re-fetches after invalidateCache() once the cache is 30 s old', async () => {
    await fetchUsage();
    vi.setSystemTime(Date.now() + 31_000);
    invalidateCache();
    await fetchUsage();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('ignores repeated invalidateCache() within 30 s (fast key presses)', async () => {
    await fetchUsage();
    for (let i = 0; i < 5; i++) {
      invalidateCache();
      await fetchUsage();
    }
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps backoff and cached data after invalidateCache() during a 429 streak', async () => {
    const first = await fetchUsage();
    vi.setSystemTime(Date.now() + 121_000);
    mockFetch.mockResolvedValue({ ok: false, status: 429, headers: new Headers() } as Response);
    expect(await fetchUsage()).toEqual(first); // 429 → failures=1, backoff 45 s
    invalidateCache();
    expect(await fetchUsage()).toEqual(first);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('bypasses TTL cache when a cached block has already reset (resets_at in past)', async () => {
    const pastTs = new Date(Date.now() - 60_000).toISOString();
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { utilization: 100, resets_at: pastTs },
        seven_day: { utilization: 50, resets_at: pastTs },
      }),
    );
    await fetchUsage();

    mockFetch.mockResolvedValueOnce(okResponse(TYPICAL_BODY));
    await fetchUsage();

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does NOT bypass cache when resets_at is in the future', async () => {
    const futureTs = new Date(Date.now() + 3_600_000).toISOString();
    mockFetch.mockResolvedValueOnce(
      okResponse({
        five_hour: { utilization: 50, resets_at: futureTs },
        seven_day: { utilization: 20, resets_at: futureTs },
      }),
    );
    await fetchUsage();
    await fetchUsage();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

// ── fetchUsage — deduplication ────────────────────────────────────────────────

describe('fetchUsage — concurrent call deduplication', () => {
  it('issues only one HTTP request for concurrent calls', async () => {
    let resolveFirst!: (v: Response) => void;
    mockFetch.mockReturnValueOnce(
      new Promise<Response>((r) => {
        resolveFirst = r;
      }),
    );

    const p1 = fetchUsage();
    const p2 = fetchUsage();

    resolveFirst(okResponse(TYPICAL_BODY));
    await Promise.all([p1, p2]);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('both concurrent callers receive the same result', async () => {
    let resolveFirst!: (v: Response) => void;
    mockFetch.mockReturnValueOnce(
      new Promise<Response>((r) => {
        resolveFirst = r;
      }),
    );

    const p1 = fetchUsage();
    const p2 = fetchUsage();
    resolveFirst(okResponse(TYPICAL_BODY));

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
  });
});

// ── invalidateCache ───────────────────────────────────────────────────────────

describe('invalidateCache', () => {
  it('forces a real fetch on the next call', async () => {
    await fetchUsage(); // populates cache
    vi.setSystemTime(Date.now() + 31_000);
    invalidateCache();
    await fetchUsage(); // must not use cache
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
