import { STANDARD_PRESSURE_ALTITUDE_KM } from '../engine/types.ts';
import type {
  AtmosphericColumn,
  EventForecast,
  EventKind,
  FullForecastBundle,
  Locale,
  LocationPoint,
  PreloadedCitySnapshot,
  PressureLevelHpa,
  PressureSample,
  SolarEventGeometry,
  WeatherModel,
} from '../engine/types.ts';
import {
  buildEventForecast,
  computeRayPathCoordinates,
  computeSolarEvent,
} from '../engine/index.ts';
import {
  haversineDistanceKm,
  searchPreloadedCatalog,
} from './japanCities.ts';
import {
  getActiveRefreshSlot,
  getNextRefreshTimestampMs,
  getSlotEpochKey,
} from './refreshSchedule.ts';
import {
  clearSnapshotMemoryCache,
  tryLoadPreloadedForecast,
} from './snapshotService.ts';

const GFS_ENDPOINT = 'https://api.open-meteo.com/v1/gfs';
const ECMWF_ENDPOINT = 'https://api.open-meteo.com/v1/ecmwf';
const CAMS_ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const GEOCODING_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';

const CUSTOMER_GFS_ENDPOINT = 'https://customer-api.open-meteo.com/v1/gfs';
const CUSTOMER_ECMWF_ENDPOINT = 'https://customer-api.open-meteo.com/v1/ecmwf';
const CUSTOMER_CAMS_ENDPOINT =
  'https://customer-air-quality-api.open-meteo.com/v1/air-quality';
const CUSTOMER_GEOCODING_ENDPOINT =
  'https://customer-geocoding-api.open-meteo.com/v1/search';

const MAX_LIVE_CACHE_AGE_MS = 18 * 60 * 60 * 1000;
const TZ_META_TTL_MS = 60 * 60 * 1000;
const LOCAL_CACHE_PREFIX = 'rosysky:forecast:v3:';
const LEGACY_SESSION_CACHE_PREFIX = 'rosysky:forecast:v2:';
const MAX_MEMORY_CACHE_ENTRIES = 24;
const BATCH_RATE_LIMIT_BACKOFF_MS = 62_000;
const BATCH_WAVE_DELAY_MS = 350;

const GFS_SURFACE_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'precipitation',
  'cape',
  'boundary_layer_height',
  'wind_speed_10m',
  'wind_direction_10m',
] as const;

const ECMWF_SURFACE_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'precipitation',
  'cape',
  'wind_speed_10m',
  'wind_direction_10m',
] as const;

const FETCH_PRESSURE_LEVELS: readonly PressureLevelHpa[] = [
  1000, 925, 850, 700, 500, 400, 300, 200,
] as const;

/** Four core synoptic steering levels requested for upper-air wind; remaining levels vector-interpolated cleanly. */
const WIND_STEERING_LEVELS: readonly PressureLevelHpa[] = [
  850, 700, 500, 300,
] as const;
const WIND_STEERING_LEVEL_SET = new Set<PressureLevelHpa>(WIND_STEERING_LEVELS);

const FETCH_RAY_DISTANCES_KM = [
  -100, 0, 75, 150, 225, 300, 400, 525, 650,
] as const;

const GFS_HOURLY_QUERY = [
  ...GFS_SURFACE_VARS,
  ...FETCH_PRESSURE_LEVELS.flatMap((p) => [
    `relative_humidity_${p}hPa`,
    `cloud_cover_${p}hPa`,
    `temperature_${p}hPa`,
    ...(WIND_STEERING_LEVEL_SET.has(p)
      ? [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`]
      : []),
  ]),
].join(',');

const ECMWF_HOURLY_QUERY = [
  ...ECMWF_SURFACE_VARS,
  ...FETCH_PRESSURE_LEVELS.flatMap((p) => [
    `relative_humidity_${p}hPa`,
    `temperature_${p}hPa`,
    ...(WIND_STEERING_LEVEL_SET.has(p)
      ? [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`]
      : []),
  ]),
].join(',');

const CAMS_HOURLY_QUERY = ['aerosol_optical_depth', 'dust', 'pm2_5'].join(',');

interface OpenMeteoHourlyMap {
  time?: number[];
  [key: string]: ReadonlyArray<number | null> | number[] | undefined;
}

interface OpenMeteoPointResponse {
  latitude?: number;
  longitude?: number;
  elevation?: number;
  utc_offset_seconds?: number;
  timezone?: string;
  hourly?: OpenMeteoHourlyMap;
  error?: boolean;
  reason?: string;
}

interface OpenMeteoGeocodingItem {
  name?: string;
  latitude?: number;
  longitude?: number;
  elevation?: number;
  timezone?: string;
  country?: string;
  country_code?: string;
  admin1?: string;
}

interface OpenMeteoGeocodingResponse {
  results?: OpenMeteoGeocodingItem[];
  error?: boolean;
  reason?: string;
}

interface CachedForecastEntry {
  savedAtMs: number;
  epochKey: string;
  bundle: FullForecastBundle;
}

interface TimezoneMetadata {
  timezone: string;
  utcOffsetSeconds: number;
  elevationM: number;
  savedAtMs: number;
}

interface RayCoordinate {
  distanceKm: number;
  lat: number;
  lon: number;
}

interface TimeBracket {
  i0: number;
  i1: number;
  alpha: number;
}

const memoryForecastCache = new Map<string, CachedForecastEntry>();
const timezoneMetaCache = new Map<string, TimezoneMetadata>();
const inFlightForecasts = new Map<string, Promise<FullForecastBundle>>();

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampLatitude(lat: number): number {
  return clamp(lat, -89.9, 89.9);
}

function normalizeLongitude(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function computeDewPointC(tempC: number, rhPct: number): number {
  const rh = clamp(rhPct, 1, 100);
  const a = 17.625;
  const b = 243.04;
  const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
  const dp = (b * gamma) / (a - gamma);
  return Number.isFinite(dp) ? Math.min(dp, tempC) : tempC - 10;
}

/**
 * Estimates pressure-level cloud cover (0..100%) for models such as ECMWF IFS
 * that provide pressure-level RH and integrated low/mid/high cloud decks
 * without explicit per-pressure-level cloud_cover fields.
 */
function estimatePressureCloudCover(
  pressureHpa: PressureLevelHpa,
  rhPct: number,
  cloudLow: number,
  cloudMid: number,
  cloudHigh: number,
): number {
  let layerCloud: number;
  let rhCrit: number;

  if (pressureHpa >= 800) {
    layerCloud = cloudLow;
    rhCrit = 80;
  } else if (pressureHpa >= 450) {
    layerCloud = cloudMid;
    rhCrit = 72;
  } else {
    layerCloud = cloudHigh;
    rhCrit = 60;
  }

  const rh = clamp(rhPct, 0, 100);
  const layer = clamp(layerCloud, 0, 100);

  if (rh >= rhCrit) {
    const rhNorm = clamp((rh - rhCrit) / (100 - rhCrit), 0, 1);
    const sundqvist = (1 - Math.sqrt(Math.max(0, 1 - rhNorm))) * 100;
    if (layer < 5) {
      return clamp(Math.min(sundqvist * 0.4, layer * 2), 0, 100);
    }
    return clamp(0.65 * sundqvist + 0.35 * layer, 0, 100);
  }

  if (layer > 25 && rh > rhCrit - 12) {
    const ramp = (rh - (rhCrit - 12)) / 12;
    return clamp(ramp * layer * 0.35, 0, 100);
  }

  return 0;
}

function formatFallbackTimezone(utcOffsetSeconds: number): string {
  const hours = Math.round(utcOffsetSeconds / 3600);
  if (hours === 0) return 'UTC';
  return hours > 0 ? `UTC+${hours}` : `UTC${hours}`;
}

function getLocalDateISO(
  nowMs: number,
  utcOffsetSeconds: number,
  dayOffset: number,
): string {
  const shiftedMs = nowMs + utcOffsetSeconds * 1000 + dayOffset * 86_400_000;
  const date = new Date(shiftedMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizePointArray<T>(data: T | T[]): T[] {
  return Array.isArray(data) ? data : [data];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function isSnapshotBatchMode(): boolean {
  const maybeProcess = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  return maybeProcess?.env?.SNAPSHOT_BATCH_MODE === '1';
}

function getOpenMeteoApiKey(): string | null {
  const maybeProcess = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  const raw = maybeProcess?.env?.OPEN_METEO_API_KEY?.trim();
  return raw && raw.length > 0 ? raw : null;
}

function buildOpenMeteoUrl(
  kind: 'gfs' | 'ecmwf' | 'cams' | 'geocoding',
  queryString: string,
): string {
  const apiKey = getOpenMeteoApiKey();
  let baseUrl: string;
  switch (kind) {
    case 'gfs':
      baseUrl = apiKey ? CUSTOMER_GFS_ENDPOINT : GFS_ENDPOINT;
      break;
    case 'ecmwf':
      baseUrl = apiKey ? CUSTOMER_ECMWF_ENDPOINT : ECMWF_ENDPOINT;
      break;
    case 'cams':
      baseUrl = apiKey ? CUSTOMER_CAMS_ENDPOINT : CAMS_ENDPOINT;
      break;
    case 'geocoding':
      baseUrl = apiKey ? CUSTOMER_GEOCODING_ENDPOINT : GEOCODING_ENDPOINT;
      break;
  }
  const authSuffix = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : '';
  return `${baseUrl}?${queryString}${authSuffix}`;
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 0;
  const seconds = Number.parseFloat(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000);
  }
  return 0;
}

async function fetchJsonWithRetry<T>(
  url: string,
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const batchMode = isSnapshotBatchMode();
  const timeoutMs = batchMode
    ? Math.max(options.timeoutMs ?? 24_000, 30_000)
    : (options.timeoutMs ?? 18_000);
  const retries = batchMode
    ? Math.max(options.retries ?? 2, 3)
    : (options.retries ?? 2);
  let lastError: Error = new Error('Network request failed');

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

    let shouldRetry = false;
    let backoffMs = 450 * 2 ** attempt + Math.floor(Math.random() * 250);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        let reason = `HTTP ${response.status}`;
        try {
          const errBody = (await response.json()) as { reason?: string };
          if (errBody && typeof errBody.reason === 'string') {
            reason = `${reason}: ${errBody.reason}`;
          }
        } catch {
          // Ignore JSON parse failures on error responses.
        }

        lastError = new Error(`Open-Meteo request failed (${reason})`);
        const isRateLimit = response.status === 429;
        const retryable = isRateLimit || response.status >= 500;

        if (retryable && attempt < retries) {
          shouldRetry = true;
          if (isRateLimit) {
            const retryAfterMs = parseRetryAfterMs(
              response.headers.get('retry-after'),
            );
            if (batchMode) {
              backoffMs = Math.max(BATCH_RATE_LIMIT_BACKOFF_MS, retryAfterMs);
              console.warn(
                `[weatherApi] Open-Meteo HTTP 429 rate limit hit; pausing ${Math.round(backoffMs / 1000)}s before retry ${attempt + 1}/${retries}...`,
              );
            } else {
              backoffMs = Math.max(
                1_200 * 2 ** attempt + Math.floor(Math.random() * 350),
                Math.min(retryAfterMs, 10_000),
              );
            }
          }
        } else {
          throw lastError;
        }
      } else {
        const json = (await response.json()) as T & {
          error?: boolean;
          reason?: string;
        };

        if (
          json &&
          !Array.isArray(json) &&
          typeof json === 'object' &&
          json.error === true
        ) {
          throw new Error(
            `Open-Meteo API error: ${json.reason ?? 'Unknown upstream error'}`,
          );
        }

        return json;
      }
    } catch (err) {
      const isAbort =
        err instanceof DOMException && err.name === 'AbortError';
      lastError = isAbort
        ? new Error(`Open-Meteo request timed out after ${timeoutMs}ms`)
        : err instanceof Error
          ? err
          : new Error(String(err));

      // Do not retry non-retryable upstream API/4xx validation errors.
      const nonRetryable =
        lastError.message.startsWith('Open-Meteo API error:') ||
        (lastError.message.startsWith('Open-Meteo request failed (HTTP 4') &&
          !lastError.message.includes('HTTP 429'));

      if (!nonRetryable && attempt < retries) {
        shouldRetry = true;
      } else {
        throw lastError;
      }
    } finally {
      globalThis.clearTimeout(timer);
    }

    if (shouldRetry) {
      await sleep(backoffMs);
    }
  }

  throw lastError;
}

function findTimeBracket(
  timesSec: readonly number[] | undefined,
  targetSec: number,
): TimeBracket {
  if (!timesSec || timesSec.length === 0) {
    return { i0: 0, i1: 0, alpha: 0 };
  }
  const n = timesSec.length;
  if (n === 1 || targetSec <= timesSec[0]) {
    return { i0: 0, i1: 0, alpha: 0 };
  }
  if (targetSec >= timesSec[n - 1]) {
    return { i0: n - 1, i1: n - 1, alpha: 0 };
  }

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timesSec[mid] <= targetSec) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const t0 = timesSec[lo];
  const t1 = timesSec[hi];
  const span = t1 - t0;
  const alpha = span > 0 ? clamp((targetSec - t0) / span, 0, 1) : 0;
  return { i0: lo, i1: hi, alpha };
}

function sampleScalar(
  values: ReadonlyArray<number | null> | undefined,
  bracket: TimeBracket,
  fallback: number,
): number {
  if (!values || values.length === 0) return fallback;
  const { i0, i1, alpha } = bracket;
  const v0 = values[i0];
  const v1 = values[i1];
  const ok0 = typeof v0 === 'number' && Number.isFinite(v0);
  const ok1 = typeof v1 === 'number' && Number.isFinite(v1);

  if (ok0 && ok1) return v0 + (v1 - v0) * alpha;
  if (ok0) return v0;
  if (ok1) return v1;

  // Gracefully recover from sporadic missing/null hourly slots (common in CAMS).
  for (let delta = 1; delta <= 12; delta++) {
    const left = i0 - delta;
    if (left >= 0) {
      const vl = values[left];
      if (typeof vl === 'number' && Number.isFinite(vl)) return vl;
    }
    const right = i1 + delta;
    if (right < values.length) {
      const vr = values[right];
      if (typeof vr === 'number' && Number.isFinite(vr)) return vr;
    }
  }

  return fallback;
}

function sampleAngleDeg(
  values: ReadonlyArray<number | null> | undefined,
  bracket: TimeBracket,
  fallback = 0,
): number {
  if (!values || values.length === 0) return fallback;
  const { i0, i1, alpha } = bracket;
  const v0 = values[i0];
  const v1 = values[i1];
  const ok0 = typeof v0 === 'number' && Number.isFinite(v0);
  const ok1 = typeof v1 === 'number' && Number.isFinite(v1);

  if (ok0 && ok1) {
    const diff = ((v1 - v0 + 540) % 360) - 180;
    return (((v0 + diff * alpha) % 360) + 360) % 360;
  }
  if (ok0) return ((v0 % 360) + 360) % 360;
  if (ok1) return ((v1 % 360) + 360) % 360;

  for (let delta = 1; delta <= 6; delta++) {
    const left = i0 - delta;
    if (left >= 0) {
      const vl = values[left];
      if (typeof vl === 'number' && Number.isFinite(vl)) {
        return ((vl % 360) + 360) % 360;
      }
    }
    const right = i1 + delta;
    if (right < values.length) {
      const vr = values[right];
      if (typeof vr === 'number' && Number.isFinite(vr)) {
        return ((vr % 360) + 360) % 360;
      }
    }
  }

  return fallback;
}

function buildCoordinateQuery(coords: readonly RayCoordinate[]): {
  latParam: string;
  lonParam: string;
} {
  const latParam = coords
    .map((c) => clampLatitude(c.lat).toFixed(4))
    .join(',');
  const lonParam = coords
    .map((c) => normalizeLongitude(c.lon).toFixed(4))
    .join(',');
  return { latParam, lonParam };
}

async function fetchModelRay(
  model: WeatherModel,
  coords: readonly RayCoordinate[],
): Promise<OpenMeteoPointResponse[]> {
  const { latParam, lonParam } = buildCoordinateQuery(coords);
  const hourly = model === 'gfs' ? GFS_HOURLY_QUERY : ECMWF_HOURLY_QUERY;
  const url = buildOpenMeteoUrl(
    model,
    `latitude=${latParam}&longitude=${lonParam}` +
      `&hourly=${hourly}&forecast_days=3&timezone=auto&timeformat=unixtime&wind_speed_unit=ms`,
  );

  const raw = await fetchJsonWithRetry<
    OpenMeteoPointResponse | OpenMeteoPointResponse[]
  >(url, { timeoutMs: 22_000, retries: 2 });

  return normalizePointArray(raw);
}

async function fetchCamsRay(
  coords: readonly RayCoordinate[],
): Promise<OpenMeteoPointResponse[] | null> {
  const { latParam, lonParam } = buildCoordinateQuery(coords);
  const url = buildOpenMeteoUrl(
    'cams',
    `latitude=${latParam}&longitude=${lonParam}` +
      `&hourly=${CAMS_HOURLY_QUERY}&forecast_days=3&timezone=auto&timeformat=unixtime`,
  );

  try {
    const raw = await fetchJsonWithRetry<
      OpenMeteoPointResponse | OpenMeteoPointResponse[]
    >(url, { timeoutMs: 16_000, retries: 1 });
    return normalizePointArray(raw);
  } catch {
    return null;
  }
}

function computeIanaUtcOffsetSeconds(
  timezone: string,
  nowMs: number,
): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(nowMs));

    const getNum = (type: string): number =>
      Number.parseInt(parts.find((p) => p.type === type)?.value ?? '', 10);

    const year = getNum('year');
    const month = getNum('month');
    const day = getNum('day');
    const hour = getNum('hour');
    const minute = getNum('minute');
    const second = getNum('second');

    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day) ||
      !Number.isFinite(hour) ||
      !Number.isFinite(minute) ||
      !Number.isFinite(second)
    ) {
      return null;
    }

    const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const offsetSec = Math.round((asUtcMs - nowMs) / 60_000) * 60;
    if (Math.abs(offsetSec) > 14 * 3600) return null;
    return offsetSec;
  } catch {
    return null;
  }
}

async function fetchLocationTimezoneMeta(
  location: LocationPoint,
): Promise<{ timezone: string; utcOffsetSeconds: number; elevationM: number }> {
  const lat = clampLatitude(location.lat);
  const lon = normalizeLongitude(location.lon);
  const metaKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = timezoneMetaCache.get(metaKey);
  if (cached && Date.now() - cached.savedAtMs < TZ_META_TTL_MS) {
    return {
      timezone: cached.timezone,
      utcOffsetSeconds: cached.utcOffsetSeconds,
      elevationM: cached.elevationM,
    };
  }

  // Zero-API fast path when an explicit IANA timezone and elevation are already known.
  if (
    location.timezone &&
    typeof location.elevationM === 'number' &&
    Number.isFinite(location.elevationM)
  ) {
    const computedOffset = computeIanaUtcOffsetSeconds(
      location.timezone,
      Date.now(),
    );
    if (computedOffset !== null) {
      const resolved = {
        timezone: location.timezone,
        utcOffsetSeconds: computedOffset,
        elevationM: location.elevationM,
      };
      timezoneMetaCache.set(metaKey, {
        ...resolved,
        savedAtMs: Date.now(),
      });
      return resolved;
    }
  }

  const fallbackOffset = Math.round(lon / 15) * 3600;
  const fallbackTz = location.timezone ?? formatFallbackTimezone(fallbackOffset);
  const fallbackElev = location.elevationM ?? 0;

  try {
    const url = buildOpenMeteoUrl(
      'gfs',
      `latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
        `&hourly=temperature_2m&forecast_days=1&timezone=auto&timeformat=unixtime`,
    );
    const raw = await fetchJsonWithRetry<
      OpenMeteoPointResponse | OpenMeteoPointResponse[]
    >(url, { timeoutMs: 10_000, retries: 1 });
    const point = normalizePointArray(raw)[0];
    const utcOffsetSeconds =
      typeof point?.utc_offset_seconds === 'number' &&
      Number.isFinite(point.utc_offset_seconds)
        ? point.utc_offset_seconds
        : fallbackOffset;
    const timezone =
      typeof point?.timezone === 'string' && point.timezone.length > 0
        ? point.timezone
        : fallbackTz;
    const elevationM =
      typeof point?.elevation === 'number' && Number.isFinite(point.elevation)
        ? point.elevation
        : fallbackElev;

    timezoneMetaCache.set(metaKey, {
      timezone,
      utcOffsetSeconds,
      elevationM,
      savedAtMs: Date.now(),
    });
    return { timezone, utcOffsetSeconds, elevationM };
  } catch {
    return {
      timezone: fallbackTz,
      utcOffsetSeconds: fallbackOffset,
      elevationM: fallbackElev,
    };
  }
}

function buildColumnsForEvent(
  model: WeatherModel,
  coords: readonly RayCoordinate[],
  weatherPoints: readonly OpenMeteoPointResponse[],
  camsPoints: readonly OpenMeteoPointResponse[] | null,
  eventTimestampMs: number,
  observerElevationFallback: number,
): AtmosphericColumn[] {
  const targetSec = eventTimestampMs / 1000;

  return coords.map((coord, idx) => {
    const wxPoint = weatherPoints[idx] ?? weatherPoints[0];
    const wxHourly = wxPoint?.hourly;
    const wxBracket = findTimeBracket(wxHourly?.time, targetSec);

    const camsPoint = camsPoints ? (camsPoints[idx] ?? camsPoints[0]) : undefined;
    const camsHourly = camsPoint?.hourly;
    const camsBracket = findTimeBracket(camsHourly?.time, targetSec);

    const temp2m = sampleScalar(wxHourly?.temperature_2m, wxBracket, 15);
    const rh2m = clamp(
      sampleScalar(wxHourly?.relative_humidity_2m, wxBracket, 60),
      0,
      100,
    );
    const dewPoint2m = sampleScalar(
      wxHourly?.dew_point_2m,
      wxBracket,
      computeDewPointC(temp2m, rh2m),
    );

    const cloudTotal = clamp(
      sampleScalar(wxHourly?.cloud_cover, wxBracket, 0),
      0,
      100,
    );
    const cloudLow = clamp(
      sampleScalar(wxHourly?.cloud_cover_low, wxBracket, 0),
      0,
      100,
    );
    const cloudMid = clamp(
      sampleScalar(wxHourly?.cloud_cover_mid, wxBracket, 0),
      0,
      100,
    );
    const cloudHigh = clamp(
      sampleScalar(wxHourly?.cloud_cover_high, wxBracket, 0),
      0,
      100,
    );

    const visibilityM = clamp(
      sampleScalar(wxHourly?.visibility, wxBracket, 20_000),
      100,
      100_000,
    );
    const precipMm = Math.max(
      0,
      sampleScalar(wxHourly?.precipitation, wxBracket, 0),
    );
    const cape = Math.max(0, sampleScalar(wxHourly?.cape, wxBracket, 0));
    const pblHeightM =
      model === 'gfs'
        ? clamp(
            sampleScalar(wxHourly?.boundary_layer_height, wxBracket, 1200),
            100,
            5000,
          )
        : 1200;
    const windSpeed10m = Math.max(
      0,
      sampleScalar(wxHourly?.wind_speed_10m, wxBracket, 3),
    );
    const windDir10m = sampleAngleDeg(wxHourly?.wind_direction_10m, wxBracket, 0);

    const aod550 = clamp(
      sampleScalar(camsHourly?.aerosol_optical_depth, camsBracket, 0.18),
      0.01,
      4.0,
    );
    const dustUgM3 = Math.max(
      0,
      sampleScalar(camsHourly?.dust, camsBracket, 10),
    );
    const pm25UgM3 = Math.max(
      0,
      sampleScalar(camsHourly?.pm2_5, camsBracket, 12),
    );
    const pm10UgM3 = Math.max(
      0,
      sampleScalar(camsHourly?.pm10, camsBracket, pm25UgM3 * 1.5),
    );

    // Build sorted wind vector anchors from 10m surface + fetched steering levels (850/700/500/300 hPa)
    interface WindAnchor {
      altKm: number;
      speedMs: number;
      dirDeg: number;
    }
    const windByPressure = new Map<PressureLevelHpa, { speedMs: number; dirDeg: number }>();
    const windAnchors: WindAnchor[] = [
      { altKm: 0.01, speedMs: windSpeed10m, dirDeg: windDir10m },
    ];
    for (const p of FETCH_PRESSURE_LEVELS) {
      const speedSeries = wxHourly?.[`wind_speed_${p}hPa`];
      if (!speedSeries || speedSeries.length === 0) continue;
      const sampledSpeed = sampleScalar(speedSeries, wxBracket, Number.NaN);
      if (!Number.isFinite(sampledSpeed)) continue;
      const clampedSpeed = Math.max(0, sampledSpeed);
      const sampledDir = sampleAngleDeg(
        wxHourly?.[`wind_direction_${p}hPa`],
        wxBracket,
        windDir10m,
      );
      windByPressure.set(p, { speedMs: clampedSpeed, dirDeg: sampledDir });
      windAnchors.push({
        altKm: STANDARD_PRESSURE_ALTITUDE_KM[p],
        speedMs: clampedSpeed,
        dirDeg: sampledDir,
      });
    }
    windAnchors.sort((a, b) => a.altKm - b.altKm);

    const interpolateSteeringWind = (
      pressureHpa: PressureLevelHpa,
      altKm: number,
    ): { speedMs: number; dirDeg: number } => {
      const direct = windByPressure.get(pressureHpa);
      if (direct) return direct;
      if (windAnchors.length === 1 || altKm <= windAnchors[0].altKm) {
        return { speedMs: windAnchors[0].speedMs, dirDeg: windAnchors[0].dirDeg };
      }
      const top = windAnchors[windAnchors.length - 1];
      if (altKm >= top.altKm) {
        return { speedMs: top.speedMs, dirDeg: top.dirDeg };
      }
      const degToRad = Math.PI / 180;
      for (let i = 0; i < windAnchors.length - 1; i++) {
        const lo = windAnchors[i];
        const hi = windAnchors[i + 1];
        if (altKm >= lo.altKm && altKm <= hi.altKm) {
          const t = (altKm - lo.altKm) / Math.max(1e-6, hi.altKm - lo.altKm);
          const uLo = -lo.speedMs * Math.sin(lo.dirDeg * degToRad);
          const vLo = -lo.speedMs * Math.cos(lo.dirDeg * degToRad);
          const uHi = -hi.speedMs * Math.sin(hi.dirDeg * degToRad);
          const vHi = -hi.speedMs * Math.cos(hi.dirDeg * degToRad);
          const u = uLo + (uHi - uLo) * t;
          const v = vLo + (vHi - vLo) * t;
          const speedMs = Math.hypot(u, v);
          const dirDeg =
            speedMs > 1e-4
              ? ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360
              : t < 0.5
                ? lo.dirDeg
                : hi.dirDeg;
          return { speedMs, dirDeg };
        }
      }
      return { speedMs: top.speedMs, dirDeg: top.dirDeg };
    };

    const levels: PressureSample[] = FETCH_PRESSURE_LEVELS.map((pressureHpa) => {
      const altitudeKm = STANDARD_PRESSURE_ALTITUDE_KM[pressureHpa];

      const tempC = sampleScalar(
        wxHourly?.[`temperature_${pressureHpa}hPa`],
        wxBracket,
        temp2m - 6.5 * Math.max(0, altitudeKm),
      );
      const rh = clamp(
        sampleScalar(
          wxHourly?.[`relative_humidity_${pressureHpa}hPa`],
          wxBracket,
          50,
        ),
        0,
        100,
      );
      const dewPointC = computeDewPointC(tempC, rh);

      const rawCloudSeries =
        model === 'gfs'
          ? wxHourly?.[`cloud_cover_${pressureHpa}hPa`]
          : undefined;
      const cloudCover = rawCloudSeries
        ? clamp(
            sampleScalar(
              rawCloudSeries,
              wxBracket,
              estimatePressureCloudCover(
                pressureHpa,
                rh,
                cloudLow,
                cloudMid,
                cloudHigh,
              ),
            ),
            0,
            100,
          )
        : estimatePressureCloudCover(
            pressureHpa,
            rh,
            cloudLow,
            cloudMid,
            cloudHigh,
          );

      const { speedMs: windSpeedMs, dirDeg: windDirDeg } =
        interpolateSteeringWind(pressureHpa, altitudeKm);

      return {
        pressureHpa,
        altitudeKm,
        tempC,
        dewPointC,
        rh,
        cloudCover,
        windSpeedMs,
        windDirDeg,
      };
    });

    const elevationM =
      typeof wxPoint?.elevation === 'number' && Number.isFinite(wxPoint.elevation)
        ? wxPoint.elevation
        : coord.distanceKm === 0
          ? observerElevationFallback
          : 0;

    return {
      distanceKm: coord.distanceKm,
      lat: coord.lat,
      lon: coord.lon,
      elevationM,
      temp2m,
      rh2m,
      dewPoint2m,
      cloudTotal,
      cloudLow,
      cloudMid,
      cloudHigh,
      visibilityM,
      precipMm,
      cape,
      pblHeightM,
      windSpeed10m,
      windDir10m,
      aod550,
      dustUgM3,
      pm25UgM3,
      pm10UgM3,
      levels,
    };
  });
}

function makeCacheKey(
  lat: number,
  lon: number,
  activeModel: WeatherModel,
  epochKey: string,
): string {
  return `${epochKey}:${lat.toFixed(2)},${lon.toFixed(2)},${activeModel}`;
}

function readCachedForecast(
  key: string,
  epochKey: string,
  requireAlternate: boolean,
): FullForecastBundle | null {
  const now = Date.now();
  const mem = memoryForecastCache.get(key);
  if (mem) {
    if (
      mem.epochKey === epochKey &&
      now - mem.savedAtMs < MAX_LIVE_CACHE_AGE_MS
    ) {
      if (!requireAlternate || Boolean(mem.bundle.alternateModelEvents)) {
        return mem.bundle;
      }
    } else {
      memoryForecastCache.delete(key);
    }
  }

  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    const storageKey = LOCAL_CACHE_PREFIX + key;
    const raw = globalThis.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedForecastEntry;
    if (
      !parsed ||
      parsed.epochKey !== epochKey ||
      typeof parsed.savedAtMs !== 'number' ||
      now - parsed.savedAtMs >= MAX_LIVE_CACHE_AGE_MS ||
      !parsed.bundle ||
      !Array.isArray(parsed.bundle.events)
    ) {
      globalThis.localStorage.removeItem(storageKey);
      return null;
    }
    if (requireAlternate && !parsed.bundle.alternateModelEvents) {
      return null;
    }
    memoryForecastCache.set(key, parsed);
    return parsed.bundle;
  } catch {
    return null;
  }
}

function pruneStaleLocalCache(currentEpochKey: string): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    const currentPrefix = `${LOCAL_CACHE_PREFIX}${currentEpochKey}:`;
    const staleKeys: string[] = [];
    for (let i = 0; i < globalThis.localStorage.length; i++) {
      const k = globalThis.localStorage.key(i);
      if (k && k.startsWith(LOCAL_CACHE_PREFIX) && !k.startsWith(currentPrefix)) {
        staleKeys.push(k);
      }
    }
    for (const k of staleKeys) {
      globalThis.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors.
  }
}

function writeCachedForecast(
  key: string,
  epochKey: string,
  bundle: FullForecastBundle,
): void {
  const entry: CachedForecastEntry = {
    savedAtMs: Date.now(),
    epochKey,
    bundle,
  };

  if (memoryForecastCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryForecastCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      memoryForecastCache.delete(oldestKey);
    }
  }
  memoryForecastCache.set(key, entry);

  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    pruneStaleLocalCache(epochKey);
    const storageKey = LOCAL_CACHE_PREFIX + key;
    const payload = JSON.stringify(entry);
    try {
      globalThis.localStorage.setItem(storageKey, payload);
    } catch {
      // Evict older forecast cache entries if localStorage quota is tight.
      const toRemove: string[] = [];
      for (let i = 0; i < globalThis.localStorage.length; i++) {
        const k = globalThis.localStorage.key(i);
        if (k && k.startsWith(LOCAL_CACHE_PREFIX)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        globalThis.localStorage.removeItem(k);
      }
      globalThis.localStorage.setItem(storageKey, payload);
    }
  } catch {
    // Ignore storage unavailability (private mode, SSR, or quota restriction).
  }
}

/**
 * Formats raw latitude/longitude coordinates into a clean LocationPoint label.
 */
export function reverseLabelLocation(lat: number, lon: number): LocationPoint {
  const clampedLat = clamp(lat, -90, 90);
  const wrappedLon = normalizeLongitude(lon);
  const latStr = `${Math.abs(clampedLat).toFixed(2)}°${clampedLat >= 0 ? 'N' : 'S'}`;
  const lonStr = `${Math.abs(wrappedLon).toFixed(2)}°${wrappedLon >= 0 ? 'E' : 'W'}`;
  const label = `${latStr}, ${lonStr}`;

  return {
    name: label,
    nameZh: label,
    lat: Number(clampedLat.toFixed(4)),
    lon: Number(wrappedLon.toFixed(4)),
  };
}

/**
 * Attempts to parse direct coordinate strings such as:
 * "31.23, 121.47", "35.68 139.76", "37.82°N, 122.48°W", "-33.86, 151.21".
 */
function parseDirectCoordinates(input: string): LocationPoint | null {
  const cleaned = input.trim();
  const match = cleaned.match(
    /^([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NSns])?\s*[,，\s]+\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?$/,
  );
  if (!match) return null;

  let lat = Number.parseFloat(match[1]);
  const latHem = match[2]?.toUpperCase();
  let lon = Number.parseFloat(match[3]);
  const lonHem = match[4]?.toUpperCase();

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (latHem === 'S') lat = -Math.abs(lat);
  if (latHem === 'N') lat = Math.abs(lat);
  if (lonHem === 'W') lon = -Math.abs(lon);
  if (lonHem === 'E') lon = Math.abs(lon);

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return reverseLabelLocation(lat, lon);
}

/**
 * Searches preloaded Japan-first catalog instantaneously first, then merges
 * deduplicated Open-Meteo Geocoding results (favoring Japanese matches) for
 * custom locations outside the preloaded catalog.
 */
export async function searchLocations(
  query: string,
  locale: Locale,
): Promise<LocationPoint[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const directCoord = parseDirectCoordinates(trimmed);
  if (directCoord) {
    return [directCoord];
  }

  const preloadedMatches = searchPreloadedCatalog(trimmed);
  const geocodingLang = /[\u3040-\u30ff]/.test(trimmed) ? 'ja' : locale;

  const url = buildOpenMeteoUrl(
    'geocoding',
    `name=${encodeURIComponent(trimmed)}` +
      `&count=8&language=${encodeURIComponent(geocodingLang)}&format=json`,
  );

  let remoteMatches: LocationPoint[] = [];

  try {
    const data = await fetchJsonWithRetry<OpenMeteoGeocodingResponse>(url, {
      timeoutMs: 8000,
      retries: 1,
    });
    if (data && Array.isArray(data.results)) {
      const japanRemote: LocationPoint[] = [];
      const otherRemote: LocationPoint[] = [];

      for (const item of data.results) {
        if (
          typeof item.name !== 'string' ||
          typeof item.latitude !== 'number' ||
          typeof item.longitude !== 'number'
        ) {
          continue;
        }

        const lat = Number(item.latitude.toFixed(4));
        const lon = Number(item.longitude.toFixed(4));

        // Deduplicate against preloaded catalog matches within 15 km.
        const isDuplicatePreloaded = preloadedMatches.some(
          (p) => haversineDistanceKm(p.lat, p.lon, lat, lon) <= 15,
        );
        if (isDuplicatePreloaded) continue;

        const isJapan =
          item.country_code === 'JP' ||
          item.country === 'Japan' ||
          item.country === '日本' ||
          item.timezone === 'Asia/Tokyo';

        const point: LocationPoint = {
          name: item.name,
          nameZh: locale === 'zh' ? item.name : undefined,
          admin: typeof item.admin1 === 'string' ? item.admin1 : undefined,
          country: typeof item.country === 'string' ? item.country : undefined,
          lat,
          lon,
          elevationM:
            typeof item.elevation === 'number' && Number.isFinite(item.elevation)
              ? item.elevation
              : undefined,
          timezone:
            typeof item.timezone === 'string' ? item.timezone : undefined,
          isPreloaded: false,
        };

        if (isJapan) {
          japanRemote.push(point);
        } else {
          otherRemote.push(point);
        }
      }

      remoteMatches = [...japanRemote, ...otherRemote];
    }
  } catch {
    // Gracefully return preloaded catalog hits even if Geocoding API fails.
  }

  return [...preloadedMatches.slice(0, 8), ...remoteMatches].slice(0, 10);
}

/**
 * Clears in-memory, snapshot, localStorage (`rosysky:forecast:v3:`), and legacy
 * sessionStorage forecast caches.
 */
export function clearForecastCache(): void {
  memoryForecastCache.clear();
  clearSnapshotMemoryCache();

  const clearStorageByPrefixes = (
    storage: Storage | undefined,
    prefixes: readonly string[],
  ): void => {
    try {
      if (!storage) return;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && prefixes.some((prefix) => k.startsWith(prefix))) {
          keys.push(k);
        }
      }
      for (const k of keys) {
        storage.removeItem(k);
      }
    } catch {
      // Ignore storage access errors.
    }
  };

  clearStorageByPrefixes(
    typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : undefined,
    [LOCAL_CACHE_PREFIX],
  );
  clearStorageByPrefixes(
    typeof globalThis.sessionStorage !== 'undefined'
      ? globalThis.sessionStorage
      : undefined,
    [LOCAL_CACHE_PREFIX, LEGACY_SESSION_CACHE_PREFIX],
  );
}

export interface FetchFullForecastOptions {
  forceLive?: boolean;
  /** Called strictly when a real live Open-Meteo network call is about to run (after snapshot & cache misses). Throw to block/rate-limit. */
  beforeLiveFetch?: () => void;
  /** Called after a real live Open-Meteo network fetch completes so caller can record API usage. */
  onLiveFetchComplete?: () => void;
}

/**
 * Fetches 3-day (6 events: Today/Tomorrow/Day+2 x Sunrise/Sunset) multi-point
 * atmospheric ray-path forecasts.
 *
 * Preload-first resolution order (unless `options.forceLive` is true):
 *  1. Static precomputed city snapshot (`./data/cities/<slug>.json`) -> ZERO API calls
 *  2. Slot-aligned `localStorage` + memory cache (valid until next JST refresh window)
 *  3. Live Open-Meteo GFS / ECMWF IFS + CAMS Air Quality multi-coordinate batch fetch
 */
export async function fetchFullForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  includeAlternateModel = true,
  options?: FetchFullForecastOptions,
): Promise<FullForecastBundle> {
  const forceLive = Boolean(options?.forceLive);
  const isBrowser = typeof window !== 'undefined';

  // Step 0: Preload-first static snapshot check (browser only, unless forceLive).
  if (!forceLive && isBrowser) {
    const preloaded = await tryLoadPreloadedForecast(location, activeModel);
    if (preloaded) {
      return preloaded;
    }
  }

  const lat = clampLatitude(location.lat);
  const lon = normalizeLongitude(location.lon);
  const epochKey = getSlotEpochKey();
  const cacheKey = makeCacheKey(lat, lon, activeModel, epochKey);

  // Step 1: Slot-aligned client cache check.
  if (!forceLive) {
    const cached = readCachedForecast(cacheKey, epochKey, includeAlternateModel);
    if (cached) {
      return {
        ...cached,
        source: 'cached_live',
        nextScheduledUpdateMs: getNextRefreshTimestampMs(),
        location: {
          ...cached.location,
          ...location,
          timezone: cached.timezone,
          elevationM: location.elevationM ?? cached.location.elevationM,
        },
      };
    }
  }

  const flightKey = `${cacheKey}:${includeAlternateModel ? 'dual' : 'single'}:${forceLive ? 'live' : 'std'}`;
  const existingFlight = inFlightForecasts.get(flightKey);
  if (existingFlight) {
    const result = await existingFlight;
    return {
      ...result,
      location: {
        ...result.location,
        ...location,
        timezone: result.timezone,
        elevationM: location.elevationM ?? result.location.elevationM,
      },
    };
  }

  // Gate real live network calls through caller's rate-limit policy before launching requests.
  options?.beforeLiveFetch?.();

  const workPromise = (async (): Promise<FullForecastBundle> => {
    // Step A: Determine exact location timezone, UTC offset, and surface elevation.
    const meta = await fetchLocationTimezoneMeta({ ...location, lat, lon });
    const { timezone, utcOffsetSeconds, elevationM } = meta;

    // Step B: Compute 6 SolarEventGeometry objects (Day 0, 1, 2 x Sunrise/Sunset).
    const nowMs = Date.now();
    const dayIndices: readonly (0 | 1 | 2)[] = [0, 1, 2];
    const kinds: readonly EventKind[] = ['sunrise', 'sunset'];

    const geometries: SolarEventGeometry[] = [];
    for (const dayIndex of dayIndices) {
      const dateISO = getLocalDateISO(nowMs, utcOffsetSeconds, dayIndex);
      for (const kind of kinds) {
        geometries.push(
          computeSolarEvent(lat, lon, dateISO, dayIndex, kind, utcOffsetSeconds),
        );
      }
    }

    // Across 3 consecutive days, solar azimuth shifts by <0.6 deg: share Day 1 ray geometry.
    const day1Sunrise =
      geometries.find((g) => g.dayIndex === 1 && g.kind === 'sunrise') ??
      geometries[0];
    const day1Sunset =
      geometries.find((g) => g.dayIndex === 1 && g.kind === 'sunset') ??
      geometries[1];

    const sunriseAz = Number.isFinite(day1Sunrise.azimuthDeg)
      ? day1Sunrise.azimuthDeg
      : 90;
    const sunsetAz = Number.isFinite(day1Sunset.azimuthDeg)
      ? day1Sunset.azimuthDeg
      : 270;

    const sunriseCoords = computeRayPathCoordinates(
      lat,
      lon,
      sunriseAz,
      FETCH_RAY_DISTANCES_KM,
    );
    const sunsetCoords = computeRayPathCoordinates(
      lat,
      lon,
      sunsetAz,
      FETCH_RAY_DISTANCES_KM,
    );

    // Combine sunrise + sunset sharing the observer origin (distanceKm === 0) once -> 17 unique coords
    const sunriseOriginIdx = sunriseCoords.findIndex((c) => c.distanceKm === 0);
    const combinedCoords: RayCoordinate[] = [...sunriseCoords];
    for (let i = 0; i < sunsetCoords.length; i++) {
      if (sunsetCoords[i].distanceKm === 0 && sunriseOriginIdx >= 0) continue;
      combinedCoords.push(sunsetCoords[i]);
    }

    const splitCombined = (
      all: OpenMeteoPointResponse[] | null,
    ): {
      sunrise: OpenMeteoPointResponse[] | null;
      sunset: OpenMeteoPointResponse[] | null;
    } => {
      if (!all || all.length === 0) return { sunrise: null, sunset: null };
      const sunrise = all.slice(0, sunriseCoords.length);
      const sunset: OpenMeteoPointResponse[] = new Array(sunsetCoords.length);
      let cursor = sunriseCoords.length;
      for (let i = 0; i < sunsetCoords.length; i++) {
        if (sunsetCoords[i].distanceKm === 0 && sunriseOriginIdx >= 0) {
          sunset[i] = all[sunriseOriginIdx] ?? all[0];
        } else {
          sunset[i] = all[cursor] ?? all[0];
          cursor++;
        }
      }
      return { sunrise, sunset };
    };

    const alternateModel: WeatherModel =
      activeModel === 'gfs' ? 'ecmwf' : 'gfs';

    // Step C: Fetch primary model, CAMS Air Quality, and optional alternate model (only 3 requests total!).
    let primaryAll: OpenMeteoPointResponse[];
    let camsAll: OpenMeteoPointResponse[] | null;
    let altAll: OpenMeteoPointResponse[] | null;

    if (isSnapshotBatchMode()) {
      primaryAll = await fetchModelRay(activeModel, combinedCoords);
      await sleep(BATCH_WAVE_DELAY_MS);
      camsAll = await fetchCamsRay(combinedCoords);
      if (includeAlternateModel) {
        await sleep(BATCH_WAVE_DELAY_MS);
        altAll = await fetchModelRay(alternateModel, combinedCoords).catch(
          () => null,
        );
      } else {
        altAll = null;
      }
    } else {
      [primaryAll, camsAll, altAll] = await Promise.all([
        fetchModelRay(activeModel, combinedCoords),
        fetchCamsRay(combinedCoords),
        includeAlternateModel
          ? fetchModelRay(alternateModel, combinedCoords).catch(() => null)
          : Promise.resolve(null),
      ]);
    }

    const primarySplit = splitCombined(primaryAll);
    const camsSplit = splitCombined(camsAll);
    const altSplit = splitCombined(altAll);
    const primarySunrise = primarySplit.sunrise ?? primaryAll;
    const primarySunset = primarySplit.sunset ?? primaryAll;
    const camsSunrise = camsSplit.sunrise;
    const camsSunset = camsSplit.sunset;
    const altSunrise = altSplit.sunrise;
    const altSunset = altSplit.sunset;

    // Step D: Build interpolated 16-point atmospheric columns & physical EventForecasts.
    const events: EventForecast[] = geometries.map((geometry) => {
      const isSunrise = geometry.kind === 'sunrise';
      const coords = isSunrise ? sunriseCoords : sunsetCoords;
      const wxPoints = isSunrise ? primarySunrise : primarySunset;
      const camsPoints = isSunrise ? camsSunrise : camsSunset;

      const columns = buildColumnsForEvent(
        activeModel,
        coords,
        wxPoints,
        camsPoints,
        geometry.eventTimestampMs,
        elevationM,
      );
      return buildEventForecast(activeModel, geometry, columns, utcOffsetSeconds);
    });

    let alternateModelEvents: EventForecast[] | undefined;
    if (includeAlternateModel && altSunrise && altSunset) {
      alternateModelEvents = geometries.map((geometry) => {
        const isSunrise = geometry.kind === 'sunrise';
        const coords = isSunrise ? sunriseCoords : sunsetCoords;
        const wxPoints = isSunrise ? altSunrise : altSunset;
        const camsPoints = isSunrise ? camsSunrise : camsSunset;

        const columns = buildColumnsForEvent(
          alternateModel,
          coords,
          wxPoints,
          camsPoints,
          geometry.eventTimestampMs,
          elevationM,
        );
        return buildEventForecast(
          alternateModel,
          geometry,
          columns,
          utcOffsetSeconds,
        );
      });
    }

    const generatedAtMs = Date.now();
    const nextScheduledUpdateMs = getNextRefreshTimestampMs(generatedAtMs);

    const bundle: FullForecastBundle = {
      location: {
        ...location,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        timezone,
        elevationM: location.elevationM ?? elevationM,
      },
      generatedAtMs,
      timezone,
      utcOffsetSeconds,
      activeModel,
      events,
      alternateModelEvents,
      source: 'live',
      nextScheduledUpdateMs,
    };

    if (isBrowser) {
      writeCachedForecast(cacheKey, epochKey, bundle);

      // Also cache the companion model under the same refresh slot so toggling
      // GFS <-> ECMWF on a custom location requires zero extra API calls.
      if (alternateModelEvents && alternateModelEvents.length > 0) {
        const altCacheKey = makeCacheKey(lat, lon, alternateModel, epochKey);
        const companionBundle: FullForecastBundle = {
          ...bundle,
          activeModel: alternateModel,
          events: alternateModelEvents,
          alternateModelEvents: events,
        };
        writeCachedForecast(altCacheKey, epochKey, companionBundle);
      }
    }

    options?.onLiveFetchComplete?.();
    return bundle;
  })();

  inFlightForecasts.set(flightKey, workPromise);
  try {
    return await workPromise;
  } finally {
    inFlightForecasts.delete(flightKey);
  }
}

/**
 * Fetches live dual-model (GFS + ECMWF IFS + CAMS) forecast data for a catalog
 * city and packages it as a `PreloadedCitySnapshot` ready for JSON serialization
 * by `scripts/generate-snapshots.ts`.
 */
export async function fetchLiveCitySnapshotData(
  location: LocationPoint,
): Promise<PreloadedCitySnapshot> {
  const bundle = await fetchFullForecast(location, 'gfs', true, {
    forceLive: true,
  });

  const generatedAtMs = bundle.generatedAtMs;
  const activeSlot = getActiveRefreshSlot(generatedAtMs);
  const nextScheduledUpdateMs = getNextRefreshTimestampMs(generatedAtMs);
  const slug =
    location.slug?.trim().toLowerCase() ||
    location.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

  return {
    version: 1,
    slug,
    location: {
      ...location,
      slug,
      lat: bundle.location.lat,
      lon: bundle.location.lon,
      timezone: bundle.timezone,
      elevationM: location.elevationM ?? bundle.location.elevationM,
      isPreloaded: true,
    },
    generatedAtMs,
    slotId: activeSlot.id,
    nextScheduledUpdateMs,
    timezone: bundle.timezone,
    utcOffsetSeconds: bundle.utcOffsetSeconds,
    gfsEvents: bundle.events,
    ecmwfEvents: bundle.alternateModelEvents,
  };
}
