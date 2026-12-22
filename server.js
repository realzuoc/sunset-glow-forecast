import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { Agent, setGlobalDispatcher } from 'undici';
import { LIVE_CACHE_RADIUS_KM } from './src/services/forecastCache.ts';
import {
  getPreloadedCityBySlug,
  haversineDistanceKm,
  PRELOADED_CITIES,
} from './src/services/japanCities.ts';
import {
  getActiveRefreshSlot,
  getActiveSlotStartMs,
  getNextRefreshTimestampMs,
  getSlotEpochKey,
  REFRESH_SCHEDULE_JST_STRINGS,
} from './src/services/refreshSchedule.ts';
import {
  fetchLiveCitySnapshotData,
  fetchServerLiveForecast,
} from './src/services/weatherApi.ts';

// Short keep-alive avoids reusing idle Open-Meteo sockets closed upstream.
setGlobalDispatcher(
  new Agent({
    keepAliveTimeout: 1_000,
    keepAliveMaxTimeout: 1_000,
    connect: { timeout: 15_000 },
  }),
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');
const configPath = path.join(__dirname, 'firebase-applet-config.json');

const firebaseConfig = JSON.parse(readFileSync(configPath, 'utf8'));
const adminApp =
  getApps()[0] ?? initializeApp({ projectId: firebaseConfig.projectId });
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
const adminAuth = getAuth(adminApp);

const OWNER_ADMIN_EMAIL = 'zc19991019@gmail.com';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_SNAPSHOT_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PAYLOAD_BASE64_BYTES = 900_000;
const MAX_GUNZIP_OUTPUT_BYTES = 5 * 1024 * 1024;
const POLICY_CACHE_TTL_MS = 30_000;
const MANIFEST_CACHE_TTL_MS = 30_000;
const SNAPSHOT_REMOTE_CHECK_TTL_MS = 60_000;
const SNAPSHOT_REFRESH_BACKOFF_MS = 3 * 60_000;
const TOKEN_CACHE_POSITIVE_TTL_MS = 60_000;
const TOKEN_CACHE_NEGATIVE_TTL_MS = 15_000;
const MAX_TOKEN_CACHE_ENTRIES = 32;
const SLOT_INDEX_TTL_MS = 15_000;
const MAX_BUNDLE_MEMORY_ENTRIES = 40;
const MAX_SHARED_DOCS_PER_SLOT = 120;
const MAX_TELEMETRY_DOCS = 60;
const HIT_FLUSH_INTERVAL_MS = 60_000;
const ROLLING_WINDOW_MS = 60 * 60 * 1000;
const READ_WINDOW_MS = 60 * 1000;
const READ_RATE_LIMIT_PER_MIN = 60;
const ADMIN_ATTEMPT_LIMIT_PER_MIN = 20;
const MAX_READ_BUCKETS = 1000;
const MAX_RATE_BUCKETS = 500;
const MAX_ADMIN_ATTEMPT_BUCKETS = 500;
const GLOBAL_SERVER_HOURLY_CAP = 120;

const DEFAULT_PUBLIC_POLICY = {
  allowPublicLiveFallback: true,
  publicCooldownSec: 20,
  publicHourlyQuota: 10,
  adminBypassLimits: true,
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const ALLOWED_ORIGINS = new Set(['https://realzuoc.github.io']);
if (typeof process.env.ALLOWED_ORIGIN === 'string' && process.env.ALLOWED_ORIGIN.trim()) {
  ALLOWED_ORIGINS.add(process.env.ALLOWED_ORIGIN.trim());
}
const IS_CLOUD_RUN = Boolean(process.env.K_SERVICE);
const ALLOW_DEV_LOCALHOST = !IS_CLOUD_RUN && process.env.NODE_ENV !== 'production';
const DEV_LOCALHOST_ORIGIN_RE = /^http:\/\/localhost(:\d+)?$/;
const STRICT_COORD_RE = /^-?\d+(?:\.\d+)?$/;
const SAFE_LABEL_RE = /^[\p{L}\p{N}\s.,'·()-]{1,80}$/u;
const UNICODE_FORMAT_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

class HttpBodyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let policyCache = { savedAtMs: 0, data: { ...DEFAULT_PUBLIC_POLICY } };
let manifestCache = { savedAtMs: 0, payload: null };
let diskManifestCitiesCache = null;
let slotIndexCache = { slotEpoch: '', savedAtMs: 0, entries: [] };
let lastHitFlushMs = 0;
let lastTelemetryPruneMs = 0;
let globalLiveTimestamps = [];

const bundleMemoryCache = new Map(); // docId -> { slotEpoch, bundle }
const pendingHitIncrements = new Map(); // docId -> delta
const inFlightSlotReservations = new Set(); // docId
const snapshotMemoryCache = new Map();
const snapshotRemoteCheckedAtMs = new Map();
const snapshotRefreshBackoffUntilMs = new Map();
const inFlightSnapshotRefreshes = new Map();
const inFlightLiveForecasts = new Map();
const verifiedTokenCache = new Map(); // sha256(token) -> { isOwner, expiresAtMs }
const ipRateBuckets = new Map();
const ipReadBuckets = new Map();
const ipAdminAttemptBuckets = new Map();

function setBoundedMap(map, key, value, maxEntries) {
  if (map.has(key)) {
    map.delete(key);
  } else {
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function parseStrictCoord(raw, min, max) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !STRICT_COORD_RE.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

function applySecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (
    typeof origin === 'string' &&
    (ALLOWED_ORIGINS.has(origin) || (ALLOW_DEV_LOCALHOST && DEV_LOCALHOST_ORIGIN_RE.test(origin)))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, status, payload, cacheControl = 'no-store', extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new HttpBodyError(413, 'Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new HttpBodyError(400, 'Invalid JSON payload'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function cleanLabel(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  let stripped = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      stripped += raw[i];
    }
  }
  const normalized = stripped.replace(UNICODE_FORMAT_RE, '').replace(/\s+/g, ' ').trim();
  const capped = normalized.slice(0, maxLen);
  return SAFE_LABEL_RE.test(capped) ? capped : '';
}

function gzipJsonToBase64(value) {
  return gzipSync(Buffer.from(JSON.stringify(value), 'utf8')).toString('base64');
}

function gunzipBase64ToJson(b64) {
  return JSON.parse(
    gunzipSync(Buffer.from(b64, 'base64'), {
      maxOutputLength: MAX_GUNZIP_OUTPUT_BYTES,
    }).toString('utf8'),
  );
}

function compactEvents(events) {
  if (!Array.isArray(events)) return events;
  return events.map((ev) => ({
    ...ev,
    crossSection: {
      distancesKm: [],
      altitudesKm: [],
      rhGrid: [],
      cloudGrid: [],
      tempGrid: [],
      extinctionGrid: [],
      terrainKm: [],
    },
  }));
}

function roundCoord2(n) {
  const v = Math.round(n * 100) / 100;
  return (Object.is(v, -0) ? 0 : v).toFixed(2);
}

function sanitizeDocId(value) {
  return String(value).replace(/[^a-zA-Z0-9._,-]/g, '_').slice(0, 120);
}

function modelsKeyForBundle(bundle) {
  if (Array.isArray(bundle.alternateModelEvents) && bundle.alternateModelEvents.length > 0) {
    return 'ecmwf,gfs';
  }
  return bundle.activeModel === 'ecmwf' ? 'ecmwf' : 'gfs';
}

function localDateISO(ms, offsetSeconds, dayOffset = 0) {
  return new Date(ms + offsetSeconds * 1000 + dayOffset * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function findSunsetVividness(snap, nowMs, dayOffset) {
  const dateISO = localDateISO(nowMs, snap.utcOffsetSeconds ?? 32400, dayOffset);
  const match = snap.gfsEvents?.find(
    (ev) => ev?.geometry?.kind === 'sunset' && ev?.geometry?.dateISO === dateISO,
  );
  return typeof match?.vividnessIndex === 'number' && Number.isFinite(match.vividnessIndex)
    ? Math.round(match.vividnessIndex * 1000) / 1000
    : undefined;
}

/**
 * Extracts the rightmost valid IP appended by Cloud Run's Google Front End
 * load balancer rather than the spoofable leftmost X-Forwarded-For entry.
 */
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const validIps = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => net.isIP(part) !== 0);
    if (validIps.length > 0) {
      return validIps[validIps.length - 1];
    }
  }
  const remote = req.socket?.remoteAddress;
  return typeof remote === 'string' && net.isIP(remote) !== 0 ? remote : 'unknown';
}

async function isVerifiedOwnerRequest(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (token.length < 100 || token.length > 4096 || token.split('.').length !== 3) {
    return false;
  }
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  const cached = verifiedTokenCache.get(tokenHash);
  if (cached && cached.expiresAtMs > now) {
    return cached.isOwner;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token, true);
    const isOwner =
      decoded.email === OWNER_ADMIN_EMAIL && decoded.email_verified === true;
    const tokenExpMs =
      typeof decoded.exp === 'number' && Number.isFinite(decoded.exp)
        ? decoded.exp * 1000
        : now + TOKEN_CACHE_POSITIVE_TTL_MS;
    const ttlMs = isOwner ? TOKEN_CACHE_POSITIVE_TTL_MS : TOKEN_CACHE_NEGATIVE_TTL_MS;
    setBoundedMap(
      verifiedTokenCache,
      tokenHash,
      { isOwner, expiresAtMs: Math.min(tokenExpMs, now + ttlMs) },
      MAX_TOKEN_CACHE_ENTRIES,
    );
    return isOwner;
  } catch {
    setBoundedMap(
      verifiedTokenCache,
      tokenHash,
      { isOwner: false, expiresAtMs: now + TOKEN_CACHE_NEGATIVE_TTL_MS },
      MAX_TOKEN_CACHE_ENTRIES,
    );
    return false;
  }
}

async function getAccessPolicyData() {
  const now = Date.now();
  if (now - policyCache.savedAtMs < POLICY_CACHE_TTL_MS) {
    return policyCache.data;
  }
  try {
    const snap = await adminDb.collection('app_config').doc('access_policy').get();
    if (snap.exists) {
      const raw = snap.data() ?? {};
      policyCache = {
        savedAtMs: now,
        data: {
          allowPublicLiveFallback:
            typeof raw.allowPublicLiveFallback === 'boolean'
              ? raw.allowPublicLiveFallback
              : DEFAULT_PUBLIC_POLICY.allowPublicLiveFallback,
          publicCooldownSec:
            typeof raw.publicCooldownSec === 'number' && Number.isFinite(raw.publicCooldownSec)
              ? Math.max(0, Math.min(3600, Math.round(raw.publicCooldownSec)))
              : DEFAULT_PUBLIC_POLICY.publicCooldownSec,
          publicHourlyQuota:
            typeof raw.publicHourlyQuota === 'number' && Number.isFinite(raw.publicHourlyQuota)
              ? Math.max(0, Math.min(500, Math.round(raw.publicHourlyQuota)))
              : DEFAULT_PUBLIC_POLICY.publicHourlyQuota,
          adminBypassLimits:
            typeof raw.adminBypassLimits === 'boolean'
              ? raw.adminBypassLimits
              : DEFAULT_PUBLIC_POLICY.adminBypassLimits,
        },
      };
    } else {
      policyCache = { savedAtMs: now, data: { ...DEFAULT_PUBLIC_POLICY } };
    }
  } catch {
    // Keep cached or default policy on transient Firestore errors.
  }
  return policyCache.data;
}

function checkFixedWindowLimit(buckets, ip, limitPerMin, maxBuckets) {
  const now = Date.now();
  const cutoff = now - READ_WINDOW_MS;
  const list = (buckets.get(ip) ?? []).filter((ts) => ts > cutoff);
  if (list.length >= limitPerMin) {
    const retryAfterSec = Math.max(1, Math.ceil((list[0] + READ_WINDOW_MS - now) / 1000));
    return {
      allowed: false,
      status: 429,
      payload: {
        error: 'Too many requests. Please retry shortly.',
        reason: 'cooldown',
        retryAfterSec,
        usedLastHour: list.length,
        hourlyLimit: limitPerMin,
      },
    };
  }
  list.push(now);
  if (buckets.size >= maxBuckets && !buckets.has(ip)) {
    for (const [key, times] of buckets) {
      if (times.every((ts) => ts <= cutoff)) buckets.delete(key);
    }
  }
  setBoundedMap(buckets, ip, list, maxBuckets);
  return { allowed: true };
}

function checkReadRateLimit(ip, isOwner) {
  if (isOwner) return { allowed: true };
  return checkFixedWindowLimit(ipReadBuckets, ip, READ_RATE_LIMIT_PER_MIN, MAX_READ_BUCKETS);
}

function checkAdminAttemptRateLimit(ip) {
  return checkFixedWindowLimit(
    ipAdminAttemptBuckets,
    ip,
    ADMIN_ATTEMPT_LIMIT_PER_MIN,
    MAX_ADMIN_ATTEMPT_BUCKETS,
  );
}

function checkAndRecordIpRateLimit(ip, policy, isOwner) {
  // Check verified owner before touching global public capacity so public traffic cannot starve owner.
  if (isOwner && policy.adminBypassLimits) return { allowed: true };
  if (!policy.allowPublicLiveFallback) {
    return {
      allowed: false,
      status: 403,
      payload: {
        error: 'Public live queries are paused',
        reason: 'disabled',
        retryAfterSec: 0,
        usedLastHour: 0,
        hourlyLimit: policy.publicHourlyQuota,
      },
    };
  }
  const now = Date.now();
  const cutoff = now - ROLLING_WINDOW_MS;
  globalLiveTimestamps = globalLiveTimestamps.filter((ts) => ts > cutoff);
  if (globalLiveTimestamps.length >= GLOBAL_SERVER_HOURLY_CAP) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((globalLiveTimestamps[0] + ROLLING_WINDOW_MS - now) / 1000),
    );
    return {
      allowed: false,
      status: 429,
      payload: {
        error: 'Server live quota reached',
        reason: 'quota',
        retryAfterSec,
        usedLastHour: globalLiveTimestamps.length,
        hourlyLimit: GLOBAL_SERVER_HOURLY_CAP,
      },
    };
  }
  const list = (ipRateBuckets.get(ip) ?? []).filter((ts) => ts > cutoff);
  if (policy.publicCooldownSec > 0 && list.length > 0) {
    const last = list[list.length - 1];
    const elapsedSec = (now - last) / 1000;
    if (elapsedSec < policy.publicCooldownSec) {
      return {
        allowed: false,
        status: 429,
        payload: {
          error: 'Cooldown active',
          reason: 'cooldown',
          retryAfterSec: Math.max(1, Math.ceil(policy.publicCooldownSec - elapsedSec)),
          usedLastHour: list.length,
          hourlyLimit: policy.publicHourlyQuota,
        },
      };
    }
  }
  if (list.length >= policy.publicHourlyQuota) {
    const oldest = list[0];
    const retryAfterSec =
      policy.publicHourlyQuota <= 0 || oldest === undefined
        ? 3600
        : Math.max(1, Math.ceil((oldest + ROLLING_WINDOW_MS - now) / 1000));
    return {
      allowed: false,
      status: 429,
      payload: {
        error: 'Hourly quota reached',
        reason: 'quota',
        retryAfterSec,
        usedLastHour: list.length,
        hourlyLimit: policy.publicHourlyQuota,
      },
    };
  }
  list.push(now);
  if (ipRateBuckets.size >= MAX_RATE_BUCKETS && !ipRateBuckets.has(ip)) {
    for (const [key, times] of ipRateBuckets) {
      if (times.every((ts) => ts <= cutoff)) ipRateBuckets.delete(key);
    }
  }
  setBoundedMap(ipRateBuckets, ip, list, MAX_RATE_BUCKETS);
  globalLiveTimestamps.push(now);
  return { allowed: true };
}

function bufferHitIncrement(docId) {
  pendingHitIncrements.set(docId, (pendingHitIncrements.get(docId) ?? 0) + 1);
  const now = Date.now();
  if (now - lastHitFlushMs < HIT_FLUSH_INTERVAL_MS) return;
  lastHitFlushMs = now;
  const entries = Array.from(pendingHitIncrements.entries()).slice(0, 20);
  if (entries.length === 0) return;
  for (const [id] of entries) pendingHitIncrements.delete(id);
  void Promise.allSettled(
    entries.map(([id, delta]) =>
      adminDb.collection('shared_forecasts').doc(id).update({
        hitCount: FieldValue.increment(delta),
      }),
    ),
  );
}

function rememberBundleInMemory(docId, slotEpoch, bundle) {
  setBoundedMap(
    bundleMemoryCache,
    docId,
    { slotEpoch, bundle },
    MAX_BUNDLE_MEMORY_ENTRIES,
  );
}

function clearStaleBundleMemory(slotEpoch) {
  for (const [key, entry] of bundleMemoryCache) {
    if (entry.slotEpoch !== slotEpoch) bundleMemoryCache.delete(key);
  }
}

async function getSlotIndexEntries(slotEpoch) {
  const now = Date.now();
  if (
    slotIndexCache.slotEpoch === slotEpoch &&
    now - slotIndexCache.savedAtMs < SLOT_INDEX_TTL_MS
  ) {
    return slotIndexCache.entries;
  }
  clearStaleBundleMemory(slotEpoch);
  const snap = await adminDb
    .collection('shared_forecasts')
    .where('slotEpoch', '==', slotEpoch)
    .select('slotEpoch', 'lat', 'lon', 'models', 'generatedAtMs')
    .limit(MAX_SHARED_DOCS_PER_SLOT)
    .get();
  const entries = snap.docs.map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      lat: Number(data.lat),
      lon: Number(data.lon),
      models: String(data.models ?? ''),
      generatedAtMs: Number(data.generatedAtMs ?? 0),
    };
  });
  slotIndexCache = { slotEpoch, savedAtMs: now, entries };
  return entries;
}

function recordTelemetryFromServer(location, source, slotEpoch) {
  const lat = Number(location?.lat);
  const lon = Number(location?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const docId = sanitizeDocId(`${roundCoord2(lat)}_${roundCoord2(lon)}`);
  const coordFallback = `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  const payload = {
    name: cleanLabel(location?.name, 80) || coordFallback,
    lat,
    lon,
    lastSearchedAtMs: Date.now(),
    lastSource: source,
    slotEpoch,
    count: FieldValue.increment(1),
  };
  const nameZh = cleanLabel(location?.nameZh, 80);
  const country = cleanLabel(location?.country, 60);
  if (nameZh) payload.nameZh = nameZh;
  if (country) payload.country = country;
  adminDb
    .collection('search_telemetry')
    .doc(docId)
    .set(payload, { merge: true })
    .catch(() => {});

  const now = Date.now();
  if (now - lastTelemetryPruneMs > 5 * 60_000) {
    lastTelemetryPruneMs = now;
    void pruneSearchTelemetry();
  }
}

async function pruneSearchTelemetry() {
  try {
    const countSnap = await adminDb.collection('search_telemetry').count().get();
    if (countSnap.data().count <= MAX_TELEMETRY_DOCS) return;
    const oldest = await adminDb
      .collection('search_telemetry')
      .orderBy('lastSearchedAtMs', 'asc')
      .select('lastSearchedAtMs')
      .limit(15)
      .get();
    if (oldest.empty) return;
    const batch = adminDb.batch();
    for (const doc of oldest.docs) batch.delete(doc.ref);
    await batch.commit();
  } catch {
    // Best-effort pruning only.
  }
}

async function pruneExpiredSharedForecasts(currentSlotEpoch) {
  try {
    const snap = await adminDb
      .collection('shared_forecasts')
      .where('slotEpoch', '!=', currentSlotEpoch)
      .select('slotEpoch')
      .limit(10)
      .get();
    if (snap.empty) return;
    const batch = adminDb.batch();
    for (const doc of snap.docs) batch.delete(doc.ref);
    await batch.commit();
  } catch {
    // Best-effort cleanup only.
  }
}

async function findSharedCacheMatch(lat, lon, model, dual) {
  const slotEpoch = getSlotEpochKey();
  const entries = await getSlotIndexEntries(slotEpoch);

  const candidates = [];
  for (const entry of entries) {
    const models = entry.models.split(',');
    if (!models.includes(model)) continue;
    if (dual && models.length < 2) continue;
    const km = haversineDistanceKm(lat, lon, entry.lat, entry.lon);
    if (km <= LIVE_CACHE_RADIUS_KM) {
      candidates.push({ id: entry.id, km, modelCount: models.length });
    }
  }
  candidates.sort((a, b) => a.km - b.km || b.modelCount - a.modelCount);

  const slotStart = getActiveSlotStartMs();
  for (const candidate of candidates) {
    const mem = bundleMemoryCache.get(candidate.id);
    if (mem && mem.slotEpoch === slotEpoch) {
      if (mem.bundle.generatedAtMs >= slotStart && mem.bundle.generatedAtMs <= Date.now() + 60_000) {
        return { id: candidate.id, bundle: mem.bundle, activeSlotCount: entries.length };
      }
      bundleMemoryCache.delete(candidate.id);
    }
    try {
      const doc = await adminDb.collection('shared_forecasts').doc(candidate.id).get();
      if (!doc.exists) continue;
      const b64 = doc.data()?.payloadGzipBase64;
      if (typeof b64 !== 'string' || !b64) continue;
      const bundle = gunzipBase64ToJson(b64);
      if (!bundle || !Array.isArray(bundle.events) || bundle.events.length < 6) continue;
      if (!(bundle.generatedAtMs >= slotStart && bundle.generatedAtMs <= Date.now() + 60_000)) {
        continue;
      }
      rememberBundleInMemory(candidate.id, slotEpoch, bundle);
      return { id: candidate.id, bundle, activeSlotCount: entries.length };
    } catch {
      // Skip corrupt entries.
    }
  }
  return { id: null, bundle: null, activeSlotCount: entries.length };
}

async function handleGetPolicy(req, res) {
  const readLimit = checkReadRateLimit(getClientIp(req), false);
  if (!readLimit.allowed) {
    sendJson(res, readLimit.status, readLimit.payload);
    return;
  }
  sendJson(res, 200, await getAccessPolicyData());
}

/** Strictly read-only, rate-limited shared cache lookup using metadata index. */
async function handleGetCachedForecast(req, url, res) {
  const readLimit = checkReadRateLimit(getClientIp(req), false);
  if (!readLimit.allowed) {
    sendJson(res, readLimit.status, readLimit.payload);
    return;
  }

  const lat = parseStrictCoord(url.searchParams.get('lat'), -90, 90);
  const lon = parseStrictCoord(url.searchParams.get('lon'), -180, 180);
  const model = url.searchParams.get('model');
  const dual = url.searchParams.get('dual') === '1';

  if (lat === null || lon === null || (model !== 'gfs' && model !== 'ecmwf')) {
    sendJson(res, 400, { error: 'Invalid lat, lon, or model parameter' });
    return;
  }

  const match = await findSharedCacheMatch(lat, lon, model, dual);
  if (match.bundle && match.id) {
    bufferHitIncrement(match.id);
    sendJson(res, 200, { hit: true, bundle: match.bundle });
    return;
  }
  sendJson(res, 200, { hit: false });
}

/**
 * Server-side live forecast fetch + Firestore shared slot cache population.
 * Only trusted upstream data returned by Open-Meteo is ever written to Firestore.
 */
async function handleGetLiveForecast(req, url, res) {
  const ip = getClientIp(req);
  const readLimit = checkReadRateLimit(ip, false);
  if (!readLimit.allowed) {
    sendJson(res, readLimit.status, readLimit.payload);
    return;
  }

  const lat = parseStrictCoord(url.searchParams.get('lat'), -90, 90);
  const lon = parseStrictCoord(url.searchParams.get('lon'), -180, 180);
  const model = url.searchParams.get('model');
  const rawLite = url.searchParams.get('lite');
  const wantLite = rawLite === null ? true : rawLite === '1';
  const wantDual = url.searchParams.get('dual') === '1';
  const wantForce = url.searchParams.get('force') === '1';

  if (lat === null || lon === null || (model !== 'gfs' && model !== 'ecmwf')) {
    sendJson(res, 400, { error: 'Invalid lat, lon, or model parameter' });
    return;
  }

  const needsAuthCheck =
    wantForce || !wantLite || wantDual || Boolean(req.headers.authorization);
  const isOwner = needsAuthCheck ? await isVerifiedOwnerRequest(req) : false;

  // Reject unprivileged callers asking for force bypass or expensive non-lite/dual queries.
  if ((wantForce || !wantLite || wantDual) && !isOwner) {
    sendJson(res, 403, {
      error: 'Full dual-model live refresh requires site owner sign-in.',
      reason: 'disabled',
      retryAfterSec: 0,
      usedLastHour: 0,
      hourlyLimit: policyCache.data.publicHourlyQuota,
    });
    return;
  }

  const forceLive = isOwner && wantForce;
  const effectiveLite = isOwner ? wantLite : true;
  const effectiveDual = isOwner && !effectiveLite && wantDual;
  const slotEpoch = getSlotEpochKey();

  let activeSlotCount = 0;
  if (!forceLive) {
    const cached = await findSharedCacheMatch(lat, lon, model, effectiveDual);
    activeSlotCount = cached.activeSlotCount;
    if (cached.bundle && cached.id) {
      bufferHitIncrement(cached.id);
      sendJson(res, 200, { hit: true, bundle: cached.bundle });
      return;
    }
  } else {
    const entries = await getSlotIndexEntries(slotEpoch);
    activeSlotCount = entries.length;
  }

  const policy = await getAccessPolicyData();
  const limitCheck = checkAndRecordIpRateLimit(ip, policy, isOwner);
  if (!limitCheck.allowed) {
    sendJson(res, limitCheck.status, limitCheck.payload);
    return;
  }

  const mode = effectiveLite ? 'lite' : effectiveDual ? 'dual' : 'single';
  const coordKey = `${roundCoord2(lat)},${roundCoord2(lon)}`;
  const expectedModels = effectiveDual ? 'ecmwf,gfs' : model;
  const expectedDocId = sanitizeDocId(`${slotEpoch}__${coordKey}__${expectedModels}`);
  const flightKey = `${slotEpoch}__${coordKey}__${model}__${mode}`;

  let workPromise = inFlightLiveForecasts.get(flightKey);
  if (!workPromise) {
    const sanitizedName = cleanLabel(url.searchParams.get('name'), 80);
    const sanitizedNameZh = cleanLabel(url.searchParams.get('nameZh'), 80);
    const sanitizedCountry = cleanLabel(url.searchParams.get('country'), 60);
    const location = {
      name: sanitizedName || coordKey,
      ...(sanitizedNameZh ? { nameZh: sanitizedNameZh } : {}),
      ...(sanitizedCountry ? { country: sanitizedCountry } : {}),
      lat,
      lon,
    };

    const alreadyIndexedExpected =
      slotIndexCache.slotEpoch === slotEpoch &&
      slotIndexCache.entries.some((e) => e.id === expectedDocId);
    const knownSlotCount = Math.max(
      activeSlotCount,
      slotIndexCache.slotEpoch === slotEpoch ? slotIndexCache.entries.length : 0,
    );
    const reservedSlot =
      alreadyIndexedExpected ||
      (!inFlightSlotReservations.has(expectedDocId) &&
        knownSlotCount + inFlightSlotReservations.size < MAX_SHARED_DOCS_PER_SLOT);
    if (reservedSlot && !alreadyIndexedExpected) {
      inFlightSlotReservations.add(expectedDocId);
    }

    workPromise = (async () => {
      try {
        const liveBundle = await fetchServerLiveForecast(location, model, mode);
        const compacted = {
          ...liveBundle,
          events: compactEvents(liveBundle.events),
          alternateModelEvents: liveBundle.alternateModelEvents
            ? compactEvents(liveBundle.alternateModelEvents)
            : undefined,
        };
        const models = modelsKeyForBundle(compacted);
        const docId = sanitizeDocId(`${slotEpoch}__${coordKey}__${models}`);
        const payloadGzipBase64 = gzipJsonToBase64(compacted);
        const serverLabel = `${coordKey} (${compacted.timezone || 'UTC'})`;
        const alreadyIndexedActual =
          slotIndexCache.slotEpoch === slotEpoch &&
          slotIndexCache.entries.some((e) => e.id === docId);

        if (
          payloadGzipBase64.length <= MAX_PAYLOAD_BASE64_BYTES &&
          (alreadyIndexedActual || (reservedSlot && docId === expectedDocId))
        ) {
          const docRef = adminDb.collection('shared_forecasts').doc(docId);
          await docRef.set(
            {
              slotEpoch,
              slotId: getActiveRefreshSlot(compacted.generatedAtMs).id,
              name: serverLabel,
              lat,
              lon,
              models,
              generatedAtMs: compacted.generatedAtMs,
              payloadGzipBase64,
              hitCount: FieldValue.increment(0),
            },
            { merge: true },
          );
          rememberBundleInMemory(docId, slotEpoch, compacted);
          if (slotIndexCache.slotEpoch === slotEpoch) {
            const idx = slotIndexCache.entries.findIndex((e) => e.id === docId);
            const nextEntry = {
              id: docId,
              lat,
              lon,
              models,
              generatedAtMs: compacted.generatedAtMs,
            };
            if (idx >= 0) {
              slotIndexCache.entries[idx] = nextEntry;
            } else {
              slotIndexCache.entries.push(nextEntry);
            }
          }
        }

        recordTelemetryFromServer(location, compacted.source || 'live_lite', slotEpoch);
        void pruneExpiredSharedForecasts(slotEpoch);
        return compacted;
      } finally {
        if (reservedSlot && !alreadyIndexedExpected) {
          inFlightSlotReservations.delete(expectedDocId);
        }
      }
    })();

    inFlightLiveForecasts.set(flightKey, workPromise);
  }

  try {
    const bundle = await workPromise;
    sendJson(res, 200, { hit: false, bundle });
  } finally {
    if (inFlightLiveForecasts.get(flightKey) === workPromise) {
      inFlightLiveForecasts.delete(flightKey);
    }
  }
}

async function loadDiskCitySnapshotAsync(slug) {
  const filePath = path.join(distDir, 'data', 'cities', `${slug}.json`);
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function loadDiskManifestCitiesAsync() {
  if (diskManifestCitiesCache !== null) {
    return diskManifestCitiesCache;
  }
  const diskCities = new Map();
  const diskManifestPath = path.join(distDir, 'data', 'manifest.json');
  try {
    const parsed = JSON.parse(await readFile(diskManifestPath, 'utf8'));
    for (const c of parsed.cities ?? []) {
      if (c?.slug) diskCities.set(c.slug, c);
    }
  } catch {
    // Missing or malformed disk manifest; rely on Firestore/memory metadata.
  }
  diskManifestCitiesCache = diskCities;
  return diskCities;
}

async function getBestSnapshotForCity(slug, slotStart) {
  const now = Date.now();
  let best = snapshotMemoryCache.get(slug) ?? null;
  if (best && best.generatedAtMs >= slotStart) {
    return best;
  }
  if (best && now - (snapshotRemoteCheckedAtMs.get(slug) ?? 0) < SNAPSHOT_REMOTE_CHECK_TTL_MS) {
    return best;
  }

  if (!best) {
    const disk = await loadDiskCitySnapshotAsync(slug);
    if (disk && (!best || disk.generatedAtMs > best.generatedAtMs)) {
      best = disk;
    }
  }

  snapshotRemoteCheckedAtMs.set(slug, now);
  try {
    const doc = await adminDb.collection('preloaded_snapshots').doc(slug).get();
    if (doc.exists) {
      const data = doc.data();
      if (
        data &&
        typeof data.generatedAtMs === 'number' &&
        (!best || data.generatedAtMs > best.generatedAtMs) &&
        typeof data.payloadGzipBase64 === 'string'
      ) {
        const remote = gunzipBase64ToJson(data.payloadGzipBase64);
        if (remote && remote.slug === slug) {
          best = remote;
        }
      }
    }
  } catch {
    // Fall back to memory/disk snapshot on transient Firestore errors.
  }
  if (best) snapshotMemoryCache.set(slug, best);
  return best;
}

async function refreshPreloadedCity(city) {
  const slug = city.slug;
  const existingPromise = inFlightSnapshotRefreshes.get(slug);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const live = await fetchLiveCitySnapshotData(city);
    const compacted = {
      ...live,
      gfsEvents: compactEvents(live.gfsEvents),
      ecmwfEvents: live.ecmwfEvents ? compactEvents(live.ecmwfEvents) : undefined,
    };
    const now = Date.now();
    const payloadGzipBase64 = gzipJsonToBase64(compacted);
    if (payloadGzipBase64.length > MAX_PAYLOAD_BASE64_BYTES) {
      throw new Error('Compressed snapshot exceeds storage limit');
    }
    const docPayload = {
      slug,
      slotId: compacted.slotId,
      slotEpoch: getSlotEpochKey(compacted.generatedAtMs),
      generatedAtMs: compacted.generatedAtMs,
      payloadGzipBase64,
    };
    const todayScore = findSunsetVividness(compacted, now, 0);
    const tomorrowScore = findSunsetVividness(compacted, now, 1);
    if (todayScore !== undefined) docPayload.todaySunsetVividness = todayScore;
    if (tomorrowScore !== undefined) docPayload.tomorrowSunsetVividness = tomorrowScore;

    await adminDb.collection('preloaded_snapshots').doc(slug).set(docPayload);
    snapshotMemoryCache.set(slug, compacted);
    snapshotRemoteCheckedAtMs.set(slug, now);
    snapshotRefreshBackoffUntilMs.delete(slug);
    manifestCache.savedAtMs = 0;
    return compacted;
  })();

  inFlightSnapshotRefreshes.set(slug, task);
  try {
    return await task;
  } finally {
    inFlightSnapshotRefreshes.delete(slug);
  }
}

async function handleGetCitySnapshot(req, slug, res) {
  const readLimit = checkReadRateLimit(getClientIp(req), false);
  if (!readLimit.allowed) {
    sendJson(res, readLimit.status, readLimit.payload);
    return;
  }
  const city = getPreloadedCityBySlug(slug);
  if (!city) {
    sendJson(res, 404, { error: 'Unknown city slug' });
    return;
  }
  const now = Date.now();
  const slotStart = getActiveSlotStartMs(now);
  let snapshot = await getBestSnapshotForCity(slug, slotStart);

  if (
    (!snapshot || snapshot.generatedAtMs < slotStart) &&
    now >= (snapshotRefreshBackoffUntilMs.get(slug) ?? 0)
  ) {
    try {
      snapshot = await refreshPreloadedCity(city);
    } catch {
      snapshotRefreshBackoffUntilMs.set(slug, Date.now() + SNAPSHOT_REFRESH_BACKOFF_MS);
    }
  }

  if (!snapshot || now - snapshot.generatedAtMs > MAX_SNAPSHOT_AGE_MS) {
    sendJson(res, 404, { error: 'Snapshot temporarily unavailable' });
    return;
  }
  sendJson(res, 200, snapshot, 'public, max-age=60');
}

async function handleGetManifest(req, res) {
  const readLimit = checkReadRateLimit(getClientIp(req), false);
  if (!readLimit.allowed) {
    sendJson(res, readLimit.status, readLimit.payload);
    return;
  }
  const now = Date.now();
  if (manifestCache.payload && now - manifestCache.savedAtMs < MANIFEST_CACHE_TTL_MS) {
    sendJson(res, 200, manifestCache.payload, 'public, max-age=30');
    return;
  }

  const remoteMeta = new Map();
  try {
    const snap = await adminDb
      .collection('preloaded_snapshots')
      .select('slug', 'generatedAtMs', 'todaySunsetVividness', 'tomorrowSunsetVividness')
      .get();
    for (const doc of snap.docs) {
      const data = doc.data();
      if (data?.slug && typeof data.generatedAtMs === 'number') {
        remoteMeta.set(data.slug, data);
      }
    }
  } catch {
    // Fall back to disk/memory metadata.
  }

  const diskCities = await loadDiskManifestCitiesAsync();

  const cities = [];
  for (const city of PRELOADED_CITIES) {
    const slug = city.slug;
    const disk = diskCities.get(slug);
    const remote = remoteMeta.get(slug);
    const mem = snapshotMemoryCache.get(slug);

    const bestMs = Math.max(
      disk?.generatedAtMs ?? 0,
      remote?.generatedAtMs ?? 0,
      mem?.generatedAtMs ?? 0,
    );
    if (bestMs <= 0) continue;

    const slotId = getActiveRefreshSlot(bestMs).id;
    const entry = {
      slug,
      name: city.name,
      nameZh: city.nameZh,
      nameJa: city.nameJa,
      region: city.region,
      country: city.country,
      lat: city.lat,
      lon: city.lon,
      elevationM: mem?.location?.elevationM ?? disk?.elevationM ?? city.elevationM,
      timezone: mem?.timezone ?? disk?.timezone ?? city.timezone,
      generatedAtMs: bestMs,
      slotId,
    };
    const src = remote && remote.generatedAtMs === bestMs ? remote : disk;
    if (typeof src?.todaySunsetVividness === 'number') {
      entry.todaySunsetVividness = src.todaySunsetVividness;
    }
    if (typeof src?.tomorrowSunsetVividness === 'number') {
      entry.tomorrowSunsetVividness = src.tomorrowSunsetVividness;
    }
    cities.push(entry);
  }

  if (cities.length === 0) {
    sendJson(res, 404, { error: 'Manifest unavailable' });
    return;
  }

  const generatedAtMs = Math.min(...cities.map((c) => c.generatedAtMs));
  const payload = {
    version: 2,
    generatedAtMs,
    slotId: getActiveRefreshSlot(generatedAtMs).id,
    nextScheduledUpdateMs: getNextRefreshTimestampMs(now),
    scheduleJst: REFRESH_SCHEDULE_JST_STRINGS,
    cities,
  };
  manifestCache = { savedAtMs: now, payload };
  sendJson(res, 200, payload, 'public, max-age=30');
}

async function handleAdminRefreshCity(req, res) {
  const attemptLimit = checkAdminAttemptRateLimit(getClientIp(req));
  if (!attemptLimit.allowed) {
    sendJson(res, attemptLimit.status, attemptLimit.payload);
    return;
  }
  const isOwner = await isVerifiedOwnerRequest(req);
  if (!isOwner) {
    sendJson(res, 403, { error: 'Owner authorization required' });
    return;
  }

  const body = await readJsonBody(req);
  if (body?.slug) {
    const city = getPreloadedCityBySlug(String(body.slug));
    if (!city) {
      sendJson(res, 404, { error: 'Unknown city slug' });
      return;
    }
    const snap = await refreshPreloadedCity(city);
    sendJson(res, 200, { ok: true, slug: city.slug, generatedAtMs: snap.generatedAtMs });
    return;
  }

  sendJson(res, 400, { error: 'Missing city slug' });
}

function serveStaticFile(urlPath, res) {
  let cleanPath;
  try {
    cleanPath = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    sendJson(res, 400, { error: 'Malformed URI encoding' });
    return;
  }
  if (cleanPath.includes('\0')) {
    sendJson(res, 400, { error: 'Invalid path' });
    return;
  }
  const relative = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let targetPath = path.resolve(distDir, relative);
  if (targetPath !== distDir && !targetPath.startsWith(distDir + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
    targetPath = path.join(distDir, 'index.html');
  }
  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl =
    ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';
  const stream = createReadStream(targetPath);
  stream.once('open', () => {
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
      });
    }
    stream.pipe(res);
  });
  stream.once('error', () => {
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Static asset read error' });
    } else {
      res.destroy();
    }
  });
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (
      typeof req.url !== 'string' ||
      req.url.length > MAX_URL_LENGTH ||
      req.url.includes('\0')
    ) {
      sendJson(res, 400, { error: 'Invalid request URL' });
      return;
    }
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL' });
      return;
    }
    const pathname = url.pathname;

    if (pathname === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, slotEpoch: getSlotEpochKey() });
      return;
    }
    if (pathname === '/api/policy' && req.method === 'GET') {
      await handleGetPolicy(req, res);
      return;
    }
    if (pathname === '/api/cache/forecast' && req.method === 'GET') {
      await handleGetCachedForecast(req, url, res);
      return;
    }
    if (pathname === '/api/forecast' && req.method === 'GET') {
      await handleGetLiveForecast(req, url, res);
      return;
    }
    if (pathname === '/api/admin/refresh-city' && req.method === 'POST') {
      await handleAdminRefreshCity(req, res);
      return;
    }
    if (pathname === '/data/manifest.json' && req.method === 'GET') {
      await handleGetManifest(req, res);
      return;
    }
    const cityMatch = pathname.match(/^\/data\/cities\/([a-z0-9-]+)\.json$/);
    if (cityMatch && req.method === 'GET') {
      await handleGetCitySnapshot(req, cityMatch[1], res);
      return;
    }
    if (pathname.startsWith('/api/') || pathname.startsWith('/data/')) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    serveStaticFile(pathname, res);
  } catch (err) {
    if (err instanceof HttpBodyError) {
      if (!res.headersSent) {
        const extra = err.status === 413 ? { Connection: 'close' } : {};
        sendJson(res, err.status, { error: err.message }, 'no-store', extra);
      }
      if (err.status === 413) {
        req.destroy();
      }
      return;
    }
    console.error('[server] Request error:', err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error' });
    }
  }
});

server.headersTimeout = 15_000;
server.requestTimeout = 35_000;
server.keepAliveTimeout = 5_000;

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
server.listen(port, host, () => {
  console.log(`RosySky Observatory listening on http://localhost:${port}`);
});
