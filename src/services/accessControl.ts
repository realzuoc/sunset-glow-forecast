import type {
  ForecastSource,
  LocationPoint,
  PublicAccessPolicy,
} from '../engine/types';

const ACCESS_POLICY_STORAGE_KEY = 'rosysky_access_policy_v1';
const LIVE_USAGE_STORAGE_KEY = 'rosysky_live_usage_v1';
const CUSTOM_SEARCHES_STORAGE_KEY = 'rosysky_custom_searches_v1';

const ROLLING_WINDOW_MS = 60 * 60 * 1000;
const MAX_CUSTOM_SEARCH_RECORDS = 20;

export const DEFAULT_PUBLIC_POLICY: PublicAccessPolicy = {
  allowPublicLiveFallback: true,
  publicCooldownSec: 20,
  publicHourlyQuota: 10,
  adminBypassLimits: true,
};

export interface RateLimitStatus {
  allowed: boolean;
  reason?: 'disabled' | 'cooldown' | 'quota';
  retryAfterSec: number;
  usedLastHour: number;
  hourlyLimit: number;
}

export interface LiveApiUsageStats {
  usedLastHour: number;
  lastCallAtMs: number | null;
}

/* --------------------------------------------------------------------------
   Public Access Policy Persistence (local cache synced with published policy)
   -------------------------------------------------------------------------- */

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizePolicy(
  raw: Partial<PublicAccessPolicy> | null | undefined,
): PublicAccessPolicy {
  return {
    allowPublicLiveFallback:
      typeof raw?.allowPublicLiveFallback === 'boolean'
        ? raw.allowPublicLiveFallback
        : DEFAULT_PUBLIC_POLICY.allowPublicLiveFallback,
    publicCooldownSec: clampInt(
      raw?.publicCooldownSec,
      DEFAULT_PUBLIC_POLICY.publicCooldownSec,
      0,
      3600,
    ),
    publicHourlyQuota: clampInt(
      raw?.publicHourlyQuota,
      DEFAULT_PUBLIC_POLICY.publicHourlyQuota,
      0,
      500,
    ),
    adminBypassLimits:
      typeof raw?.adminBypassLimits === 'boolean'
        ? raw.adminBypassLimits
        : DEFAULT_PUBLIC_POLICY.adminBypassLimits,
  };
}

export function readPublicAccessPolicy(): PublicAccessPolicy {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_PUBLIC_POLICY };
    }
    const raw = window.localStorage.getItem(ACCESS_POLICY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PUBLIC_POLICY };
    const parsed = JSON.parse(raw) as Partial<PublicAccessPolicy>;
    return normalizePolicy(parsed);
  } catch {
    return { ...DEFAULT_PUBLIC_POLICY };
  }
}

export function savePublicAccessPolicy(policy: PublicAccessPolicy): void {
  const normalized = normalizePolicy(policy);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      ACCESS_POLICY_STORAGE_KEY,
      JSON.stringify(normalized),
    );
  } catch {
    // ignore storage quota errors
  }
}

/* --------------------------------------------------------------------------
   Rolling 60-Minute Public Live API Usage Tracker & Rate Limiter
   -------------------------------------------------------------------------- */

function readPrunedUsageTimestamps(nowMs: number = Date.now()): number[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(LIVE_USAGE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = nowMs - ROLLING_WINDOW_MS;
    const pruned = parsed
      .filter(
        (ts): ts is number =>
          typeof ts === 'number' &&
          Number.isFinite(ts) &&
          ts > cutoff &&
          ts <= nowMs + 60_000,
      )
      .sort((a, b) => a - b);
    if (pruned.length !== parsed.length) {
      window.localStorage.setItem(LIVE_USAGE_STORAGE_KEY, JSON.stringify(pruned));
    }
    return pruned;
  } catch {
    return [];
  }
}

export function getLiveApiUsageStats(): LiveApiUsageStats {
  const timestamps = readPrunedUsageTimestamps();
  return {
    usedLastHour: timestamps.length,
    lastCallAtMs: timestamps.length > 0 ? timestamps[timestamps.length - 1] : null,
  };
}

export function recordLiveApiUsage(): void {
  const nowMs = Date.now();
  const timestamps = readPrunedUsageTimestamps(nowMs);
  timestamps.push(nowMs);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LIVE_USAGE_STORAGE_KEY, JSON.stringify(timestamps));
  } catch {
    // ignore storage errors
  }
}

export function resetLiveApiUsage(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(LIVE_USAGE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function checkPublicLiveAccess(
  isAdmin: boolean,
  policy: PublicAccessPolicy,
): RateLimitStatus {
  const nowMs = Date.now();
  const normalized = normalizePolicy(policy);
  const timestamps = readPrunedUsageTimestamps(nowMs);
  const usedLastHour = timestamps.length;
  const lastCallAtMs = usedLastHour > 0 ? timestamps[usedLastHour - 1] : null;
  const hourlyLimit = normalized.publicHourlyQuota;

  if (isAdmin && normalized.adminBypassLimits) {
    return {
      allowed: true,
      retryAfterSec: 0,
      usedLastHour,
      hourlyLimit,
    };
  }

  if (!normalized.allowPublicLiveFallback) {
    return {
      allowed: false,
      reason: 'disabled',
      retryAfterSec: 0,
      usedLastHour,
      hourlyLimit,
    };
  }

  if (normalized.publicCooldownSec > 0 && lastCallAtMs !== null) {
    const elapsedSec = (nowMs - lastCallAtMs) / 1000;
    if (elapsedSec < normalized.publicCooldownSec) {
      return {
        allowed: false,
        reason: 'cooldown',
        retryAfterSec: Math.max(1, Math.ceil(normalized.publicCooldownSec - elapsedSec)),
        usedLastHour,
        hourlyLimit,
      };
    }
  }

  if (usedLastHour >= hourlyLimit) {
    const oldestMs = timestamps[0];
    const retryAfterSec =
      hourlyLimit <= 0 || oldestMs === undefined
        ? 3600
        : Math.max(1, Math.ceil((oldestMs + ROLLING_WINDOW_MS - nowMs) / 1000));
    return {
      allowed: false,
      reason: 'quota',
      retryAfterSec,
      usedLastHour,
      hourlyLimit,
    };
  }

  return {
    allowed: true,
    retryAfterSec: 0,
    usedLastHour,
    hourlyLimit,
  };
}

/* --------------------------------------------------------------------------
   Custom (Non-Preloaded) City Search Telemetry (localStorage fallback)
   -------------------------------------------------------------------------- */

export interface CustomCitySearchRecord {
  id?: string;
  name: string;
  nameZh?: string;
  country?: string;
  lat: number;
  lon: number;
  count: number;
  lastSearchedAtMs: number;
  lastSource: ForecastSource;
}

function roundCoord2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function customCityCoordKey(lat: number, lon: number): string {
  return `${roundCoord2(lat).toFixed(2)},${roundCoord2(lon).toFixed(2)}`;
}

function isForecastSource(value: unknown): value is ForecastSource {
  return (
    value === 'snapshot' ||
    value === 'live' ||
    value === 'live_lite' ||
    value === 'cached_live' ||
    value === 'regional_proxy'
  );
}

function normalizeCustomSearchRecord(raw: unknown): CustomCitySearchRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<CustomCitySearchRecord>;
  if (
    typeof candidate.name !== 'string' ||
    !candidate.name.trim() ||
    typeof candidate.lat !== 'number' ||
    !Number.isFinite(candidate.lat) ||
    typeof candidate.lon !== 'number' ||
    !Number.isFinite(candidate.lon) ||
    typeof candidate.count !== 'number' ||
    !Number.isFinite(candidate.count) ||
    candidate.count < 1 ||
    typeof candidate.lastSearchedAtMs !== 'number' ||
    !Number.isFinite(candidate.lastSearchedAtMs) ||
    !isForecastSource(candidate.lastSource)
  ) {
    return null;
  }

  return {
    ...(typeof candidate.id === 'string' && candidate.id ? { id: candidate.id } : {}),
    name: candidate.name.trim(),
    ...(typeof candidate.nameZh === 'string' && candidate.nameZh.trim()
      ? { nameZh: candidate.nameZh.trim() }
      : {}),
    ...(typeof candidate.country === 'string' && candidate.country.trim()
      ? { country: candidate.country.trim() }
      : {}),
    lat: candidate.lat,
    lon: candidate.lon,
    count: Math.max(1, Math.round(candidate.count)),
    lastSearchedAtMs: candidate.lastSearchedAtMs,
    lastSource: candidate.lastSource,
  };
}

export function getCustomCitySearches(): CustomCitySearchRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(CUSTOM_SEARCHES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const deduped = new Map<string, CustomCitySearchRecord>();
    for (const item of parsed) {
      const normalized = normalizeCustomSearchRecord(item);
      if (!normalized) continue;
      const key = customCityCoordKey(normalized.lat, normalized.lon);
      const existing = deduped.get(key);
      if (!existing || normalized.lastSearchedAtMs > existing.lastSearchedAtMs) {
        deduped.set(key, normalized);
      }
    }

    return Array.from(deduped.values())
      .sort((a, b) => b.lastSearchedAtMs - a.lastSearchedAtMs)
      .slice(0, MAX_CUSTOM_SEARCH_RECORDS);
  } catch {
    return [];
  }
}

export function recordCustomCitySearch(
  location: LocationPoint,
  source: ForecastSource,
): void {
  if (
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lon) ||
    !isForecastSource(source)
  ) {
    return;
  }

  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const existingList = getCustomCitySearches();
    const key = customCityCoordKey(location.lat, location.lon);
    const nowMs = Date.now();
    const existingIdx = existingList.findIndex(
      (item) => customCityCoordKey(item.lat, item.lon) === key,
    );

    const trimmedName = location.name?.trim();
    const trimmedNameZh = location.nameZh?.trim();
    const trimmedCountry = location.country?.trim();

    let nextList: CustomCitySearchRecord[];
    if (existingIdx >= 0) {
      const prev = existingList[existingIdx];
      const merged: CustomCitySearchRecord = {
        name: trimmedName || prev.name,
        ...(trimmedNameZh || prev.nameZh
          ? { nameZh: trimmedNameZh || prev.nameZh }
          : {}),
        ...(trimmedCountry || prev.country
          ? { country: trimmedCountry || prev.country }
          : {}),
        lat: location.lat,
        lon: location.lon,
        count: prev.count + 1,
        lastSearchedAtMs: nowMs,
        lastSource: source,
      };
      nextList = [
        merged,
        ...existingList.slice(0, existingIdx),
        ...existingList.slice(existingIdx + 1),
      ];
    } else {
      const created: CustomCitySearchRecord = {
        name:
          trimmedName || `${location.lat.toFixed(2)}, ${location.lon.toFixed(2)}`,
        ...(trimmedNameZh ? { nameZh: trimmedNameZh } : {}),
        ...(trimmedCountry ? { country: trimmedCountry } : {}),
        lat: location.lat,
        lon: location.lon,
        count: 1,
        lastSearchedAtMs: nowMs,
        lastSource: source,
      };
      nextList = [created, ...existingList];
    }

    const capped = nextList
      .sort((a, b) => b.lastSearchedAtMs - a.lastSearchedAtMs)
      .slice(0, MAX_CUSTOM_SEARCH_RECORDS);

    window.localStorage.setItem(
      CUSTOM_SEARCHES_STORAGE_KEY,
      JSON.stringify(capped),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function clearCustomCitySearches(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(CUSTOM_SEARCHES_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}
