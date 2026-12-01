/**
 * Anthropic OAuth usage API client.
 *
 * Features:
 * - In-memory cache with 120 s TTL
 * - Pending-promise mutex (no concurrent in-flight requests)
 * - Exponential backoff on repeated failures (45 s / 90 s / 180 s / 300 s)
 * - Re-reads credentials on 401/403
 * - Resilient field parsing (handles renamed API fields)
 *
 * ── 429 / Retry-After — INTENTIONALLY NOT HONOURED ─────────────────────────
 * The API returns 429 at every poll until the user opens Claude Code for the
 * first time after a PC restart (the OAuth token is not "warm" yet). If we
 * respected the Retry-After header (typically ~1 h), the plugin would show
 * stale / blank data for a full hour even though usage data becomes available
 * the moment the user launches Claude Code.
 *
 * Instead we treat 429 like any other transient error: increment the failure
 * counter (triggering the normal 45 s → 90 s → … backoff), log a warning, and
 * return stale cache. Once the API starts returning 200 the backoff resets and
 * the display updates within one normal poll cycle.
 *
 * DO NOT add Retry-After enforcement here. The cold-start 429 storm is the
 * expected steady state on a freshly booted machine.
 * ────────────────────────────────────────────────────────────────────────────
 */

import { logger } from './log';
import { readCredentials } from './credentials';

const USAGE_API_URL = 'https://api.anthropic.com/api/oauth/usage';
const CACHE_TTL_MS = 120_000;
/** Minimum cache age before a key press (invalidateCache) forces a new fetch. */
const MIN_REFRESH_MS = 30_000;
const TOKEN_EXPIRY_MARGIN_MS = 10 * 60 * 1_000; // 10 minutes
const BACKOFF_INTERVALS_MS = [45_000, 90_000, 180_000, 300_000];

export interface UsageData {
  fiveHourPercent: number | null;
  fiveHourResetsAt: string | null;
  sevenDayPercent: number | null;
  sevenDayResetsAt: string | null;
  /** Monthly usage-credits (extra_usage) utilization; null when disabled. */
  creditsPercent: number | null;
  creditsResetsAt: string | null;
  /** 'subscription' when rate-limit fields are present; 'api' otherwise. */
  inferredBillingType: 'subscription' | 'api';
}

// ── module-level state ────────────────────────────────────────────────────────

let cachedData: UsageData | null = null;
let cacheTimestamp = 0;
let consecutiveFailures = 0;
/** Set by invalidateCache(): shortens the TTL to MIN_REFRESH_MS for the next call. */
let forceRefresh = false;
/** When the last HTTP attempt started; backoff counts from here, not from the last success. */
let lastAttemptTimestamp = 0;
/** Pending fetch promise — prevents concurrent requests. */
let pendingFetch: Promise<UsageData | null> | null = null;

// ── public API ────────────────────────────────────────────────────────────────

/**
 * Returns usage data, using the in-memory cache when fresh.
 * Never throws — returns null (or stale cache) on any error.
 */
export async function fetchUsage(): Promise<UsageData | null> {
  // Return from cache if still fresh AND no block has reset since the last fetch.
  // If a resets_at timestamp has passed, the cached utilization is for the old
  // block — bypass the cache so we pick up the new block's (near-zero) data.
  const age = Date.now() - cacheTimestamp;
  if (cachedData && age < (forceRefresh ? MIN_REFRESH_MS : CACHE_TTL_MS)) {
    if (!isDataStale(cachedData)) {
      logger.info(`[claude-deck] fetchUsage — cache hit (age=${Math.round(age / 1_000)}s)`);
      return cachedData;
    }
    logger.info('[claude-deck] fetchUsage — block has reset, bypassing TTL cache');
  }

  // Apply backoff if we have stale cache and are in a failure streak
  // (but not when a block reset was detected — we want fresh data then).
  const backoff = getBackoffMs();
  const sinceAttempt = Date.now() - lastAttemptTimestamp;
  if (backoff > 0 && cachedData && sinceAttempt < backoff && !isDataStale(cachedData)) {
    logger.info(
      `[claude-deck] fetchUsage — backoff (failures=${consecutiveFailures} wait=${backoff / 1_000}s)`,
    );
    return cachedData;
  }

  // Deduplicate concurrent callers.
  if (pendingFetch) {
    logger.info('[claude-deck] fetchUsage — joining pending fetch');
    return pendingFetch;
  }
  forceRefresh = false;
  lastAttemptTimestamp = Date.now();
  pendingFetch = doFetch();
  try {
    return await pendingFetch;
  } finally {
    pendingFetch = null;
  }
}

/**
 * Forces a real fetch on the next call if the cache is older than MIN_REFRESH_MS.
 * Keeps cachedData as the fallback for 429 / errors, and keeps backoff active,
 * so fast repeated key presses cannot flood the API or blank the buttons.
 */
export function invalidateCache(): void {
  forceRefresh = true;
}

/** @internal Resets all module-level state. Only for use in tests. */
export function _resetStateForTesting(): void {
  cachedData = null;
  cacheTimestamp = 0;
  lastAttemptTimestamp = 0;
  consecutiveFailures = 0;
  forceRefresh = false;
  pendingFetch = null;
}

// ── private helpers ───────────────────────────────────────────────────────────

function getBackoffMs(): number {
  if (consecutiveFailures <= 0) return 0;
  return BACKOFF_INTERVALS_MS[Math.min(consecutiveFailures - 1, BACKOFF_INTERVALS_MS.length - 1)];
}

/**
 * Returns true when any usage block in `data` has already reset
 * (its resets_at timestamp is in the past).  In that case the cached
 * utilization values describe the OLD block and should not be served.
 */
function isDataStale(data: UsageData): boolean {
  const now = Date.now();
  if (data.fiveHourResetsAt !== null && new Date(data.fiveHourResetsAt).getTime() < now)
    return true;
  if (data.sevenDayResetsAt !== null && new Date(data.sevenDayResetsAt).getTime() < now)
    return true;
  return false;
}

async function doFetch(): Promise<UsageData | null> {
  logger.info('[claude-deck] doFetch — reading credentials');
  const creds = await readCredentials();
  if (!creds) {
    // Credential absence is not a network failure — do not increment
    // consecutiveFailures. The 120 s poll interval is already an appropriate
    // retry cadence, and we don't want backoff to delay recovery once
    // credentials reappear.
    logger.warn('[claude-deck] No OAuth credentials found');
    return cachedData;
  }
  logger.info('[claude-deck] doFetch — credentials ok, firing HTTP request');

  try {
    // Log token expiry as a warning but proceed regardless. The server will
    // return 401/403 if the token is truly invalid; the plugin cannot refresh
    // tokens itself, so failing early only produces a permanent error state.
    if (creds.expiresAt) {
      const ttl = creds.expiresAt - Date.now();
      if (ttl <= 0) {
        logger.warn('[claude-deck] OAuth token appears expired — attempting fetch anyway');
      } else if (ttl < TOKEN_EXPIRY_MARGIN_MS) {
        logger.warn(
          `[claude-deck] OAuth token expires in ${Math.round(ttl / 60_000)}m — attempting fetch anyway`,
        );
      }
    }

    logger.info('[claude-deck] fetch start');
    const res = await fetch(USAGE_API_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    logger.info(`[claude-deck] fetch response status=${res.status}`);

    if (res.status === 429) {
      consecutiveFailures++;
      // Retry-After is intentionally ignored — see module-level comment at the top of this file.
      logger.warn(`[claude-deck] Rate limited (429). Backoff: ${getBackoffMs() / 1_000}s`);
      return cachedData;
    }

    if (res.status === 401 || res.status === 403) {
      consecutiveFailures++;
      logger.warn(`[claude-deck] Auth error ${res.status} — will re-read credentials next attempt`);
      return cachedData;
    }

    if (!res.ok) {
      consecutiveFailures++;
      logger.warn(`[claude-deck] API error ${res.status} ${res.statusText}`);
      return cachedData;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (await res.json()) as Record<string, any>;

    const hasRateLimitData = body.five_hour != null || body.seven_day != null;
    const fiveHourPercent = parseUtilization(body.five_hour);
    const sevenDayPercent = parseUtilization(body.seven_day);

    // The API returns utilization already in percentage form (0–100 integers,
    // e.g. { "utilization": 8 } means 8%).  No multiplication needed.

    const result: UsageData = {
      fiveHourPercent,
      fiveHourResetsAt: parseResetsAt(body.five_hour),
      sevenDayPercent,
      sevenDayResetsAt: parseResetsAt(body.seven_day),
      creditsPercent: parseCreditsPercent(body.extra_usage),
      creditsResetsAt: nextMonthStartUtc(),
      inferredBillingType: hasRateLimitData ? 'subscription' : 'api',
    };

    // If the API is still serving data whose resets_at has already passed, the
    // utilization reflects the OLD block.  Null it out so the button shows the
    // nodata state (–%) instead of the previous block's high value.  Fresh data
    // (with an updated resets_at) will arrive on the next poll.
    const nowMs = Date.now();
    if (result.fiveHourResetsAt !== null && new Date(result.fiveHourResetsAt).getTime() < nowMs) {
      logger.info('[claude-deck] 5h block has already reset — clearing stale utilization');
      result.fiveHourPercent = null;
    }
    if (result.sevenDayResetsAt !== null && new Date(result.sevenDayResetsAt).getTime() < nowMs) {
      logger.info('[claude-deck] 7d block has already reset — clearing stale utilization');
      result.sevenDayPercent = null;
    }

    logger.info(
      `[claude-deck] 5h=${result.fiveHourPercent?.toFixed(1) ?? 'null'}%  7d=${result.sevenDayPercent?.toFixed(1) ?? 'null'}%`,
    );

    cachedData = result;
    cacheTimestamp = Date.now();
    consecutiveFailures = 0;
    return result;
  } catch (err) {
    consecutiveFailures++;
    logger.error(`[claude-deck] Fetch failed: ${err}`);
    return cachedData;
  }
}

/**
 * Credits utilization from extra_usage; null when disabled.
 * The API sends utilization: null when used_credits is 0, so fall back to used / limit.
 */
export function parseCreditsPercent(obj: unknown): number | null {
  if (obj == null || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (!o.is_enabled) return null;
  const pct = parseUtilization(o);
  if (pct !== null) return pct;
  if (
    typeof o.used_credits === 'number' &&
    typeof o.monthly_limit === 'number' &&
    o.monthly_limit > 0
  )
    return (o.used_credits / o.monthly_limit) * 100;
  return null;
}

/**
 * extra_usage has no resets_at field, so assume credits reset on the 1st of the month.
 * shortcut: assumes UTC midnight, switch to an API field if one appears.
 */
export function nextMonthStartUtc(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

/**
 * Extracts utilization from a rate-limit object.
 * Tolerates: { utilization }, { percentage }, { percent }, { usage }, or bare number.
 */
export function parseUtilization(obj: unknown): number | null {
  if (obj == null) return null;
  if (typeof obj === 'number') return obj;
  if (typeof obj === 'object') {
    const o = obj as Record<string, unknown>;
    for (const key of ['utilization', 'percentage', 'percent', 'usage'] as const) {
      if (typeof o[key] === 'number') return o[key] as number;
    }
  }
  return null;
}

/**
 * Extracts the reset timestamp from a rate-limit object.
 * Tolerates: resets_at, resetsAt, reset_at, expires_at.
 */
export function parseResetsAt(obj: unknown): string | null {
  if (obj == null || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  for (const key of ['resets_at', 'resetsAt', 'reset_at', 'expires_at'] as const) {
    if (typeof o[key] === 'string') return o[key] as string;
  }
  return null;
}
