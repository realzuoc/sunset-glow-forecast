import type {
  ForecastSource,
  LocationPoint,
  PublicAccessPolicy,
} from '../engine/types';

const ADMIN_CREDENTIAL_SALT = 'rosysky-admin-v1';
const ADMIN_CREDENTIAL_HASH =
  'f539cbd682064b5918c9d8fc44bc92021be146efe76bb85297067e56d11755d6';

const ADMIN_SESSION_STORAGE_KEY = 'rosysky_admin_session_v1';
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
   Salted SHA-256 Digest (Web Crypto + Verified Pure-JS FIPS 180-4 Fallback)
   -------------------------------------------------------------------------- */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function encodeUtf8(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i);
      code = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function sha256HexFallback(input: string): string {
  const data = encodeUtf8(input);
  const byteLen = data.length;
  const totalLen = Math.ceil((byteLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(data);
  padded[byteLen] = 0x80;

  const view = new DataView(padded.buffer);
  const bitLenHigh = Math.floor(byteLen / 0x20000000);
  const bitLenLow = (byteLen << 3) >>> 0;
  view.setUint32(totalLen - 8, bitLenHigh, false);
  view.setUint32(totalLen - 4, bitLenLow, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const sigma1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const sigma0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return bytesToHex(out);
}

async function computeSha256Hex(input: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const encoded = encodeUtf8(input);
      const buffer = encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength,
      ) as ArrayBuffer;
      const digest = await subtle.digest('SHA-256', buffer);
      return bytesToHex(new Uint8Array(digest));
    } catch {
      // Fall back to pure-JS implementation when Web Crypto is unavailable
    }
  }
  return sha256HexFallback(input);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyAdminCredentials(
  username: string,
  password: string,
): Promise<boolean> {
  const normalizedUser = username.trim().toLowerCase();
  if (!normalizedUser || !password) return false;
  const payload = `${ADMIN_CREDENTIAL_SALT}:${normalizedUser}:${password}`;
  const digest = await computeSha256Hex(payload);
  return timingSafeHexEqual(digest, ADMIN_CREDENTIAL_HASH);
}

/* --------------------------------------------------------------------------
   Admin Session State (sessionStorage — tab-scoped)
   -------------------------------------------------------------------------- */

export function isAdminSessionActive(): boolean {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    return window.sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdminSession(active: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (active) {
      window.sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, '1');
    } else {
      window.sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors in restricted environments
  }
}

/* --------------------------------------------------------------------------
   Public Access Policy Persistence (localStorage)
   -------------------------------------------------------------------------- */

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizePolicy(raw: Partial<PublicAccessPolicy> | null | undefined): PublicAccessPolicy {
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
   Custom (Non-Preloaded) City Search Telemetry (localStorage)
   -------------------------------------------------------------------------- */

export interface CustomCitySearchRecord {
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
