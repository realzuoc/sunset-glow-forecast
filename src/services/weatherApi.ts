import {
  RAY_SAMPLE_DISTANCES_KM,
  STANDARD_PRESSURE_ALTITUDE_KM,
} from '../engine/types.ts';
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
  destinationPoint,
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
  computeIanaUtcOffsetSeconds,
  prepareForecastEvents,
  tryLoadPreloadedForecast,
} from './snapshotService.ts';
import {
  clearLocalForecastCache,
  LIVE_CACHE_RADIUS_KM,
  readForecastCache,
  writeForecastCache,
} from './forecastCache.ts';
import {
  fetchLiveViaSharedServer,
  fetchSharedForecastCache,
} from './sharedCacheClient.ts';

const GFS_ENDPOINT = 'https://api.open-meteo.com/v1/gfs';
const ECMWF_ENDPOINT = 'https://api.open-meteo.com/v1/ecmwf';
const CAMS_ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const GEOCODING_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';
const NOMINATIM_SEARCH_ENDPOINT = 'https://nominatim.openstreetmap.org/search';

const CUSTOMER_GFS_ENDPOINT = 'https://customer-api.open-meteo.com/v1/gfs';
const CUSTOMER_ECMWF_ENDPOINT = 'https://customer-api.open-meteo.com/v1/ecmwf';
const CUSTOMER_CAMS_ENDPOINT =
  'https://customer-air-quality-api.open-meteo.com/v1/air-quality';
const CUSTOMER_GEOCODING_ENDPOINT =
  'https://customer-geocoding-api.open-meteo.com/v1/search';

const TZ_META_TTL_MS = 60 * 60 * 1000;
const BATCH_RATE_LIMIT_BACKOFF_MS = 62_000;
const MAX_BATCH_BACKOFF_MS = 70_000;
const BATCH_WAVE_DELAY_MS = 350;
const NOMINATIM_TIMEOUT_MS = 5_000;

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

/** Lightweight ray-path sampling distances (7 distances -> 13 unique coords across sunrise + sunset). */
export const LITE_RAY_DISTANCES_KM = [
  -100, 0, 100, 200, 325, 475, 650,
] as const;

/** Minimal emergency ray-path distances for HTTP 429 / timeout degradation (3 distances -> 5 unique coords). */
export const MICRO_RAY_DISTANCES_KM = [0, 200, 400] as const;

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

interface NominatimSearchItem {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  address?: {
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    hamlet?: string;
    suburb?: string;
    county?: string;
    state?: string;
    province?: string;
    region?: string;
    country?: string;
    country_code?: string;
  };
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

interface RayBatchPlan {
  sunriseCoords: RayCoordinate[];
  sunsetCoords: RayCoordinate[];
  combinedCoords: RayCoordinate[];
  sunriseOriginIdx: number;
  split: (all: OpenMeteoPointResponse[] | null) => {
    sunrise: OpenMeteoPointResponse[] | null;
    sunset: OpenMeteoPointResponse[] | null;
  };
}

interface FetchJsonOptions {
  timeoutMs?: number;
  retries?: number;
  batchMode?: boolean;
}

interface TimeBracket {
  i0: number;
  i1: number;
  alpha: number;
}

const timezoneMetaCache = new Map<string, TimezoneMetadata>();

interface ForecastRequest {
  location: LocationPoint;
  model: WeatherModel;
  dual: boolean;
  forceLive: boolean;
  slot: string;
  promise: Promise<FullForecastBundle>;
}
const inFlightForecasts = new Set<ForecastRequest>();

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
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000));
  const timestamp = Date.parse(headerVal);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

/** Long cooldowns must stop the batch, including alternate models and city retries. */
export class BatchRateLimitError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super(`Open-Meteo HTTP 429. Retry after ${Math.ceil(retryAfterMs / 1000)} seconds.`);
    this.name = 'BatchRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

function isRateLimitOrTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
    const msg = err.message.toLowerCase();
    return (
      msg.includes('http 429') ||
      msg.includes('429') ||
      msg.includes('rate limit') ||
      msg.includes('timed out') ||
      msg.includes('timeout') ||
      msg.includes('abort')
    );
  }
  return false;
}

class UpstreamError extends Error {}

async function fetchJsonWithRetry<T>(
  url: string,
  { timeoutMs = 18_000, retries = 1, batchMode = false }: FetchJsonOptions,
): Promise<T> {
  const deadlineMs = batchMode ? 30_000 : timeoutMs;
  const maxNetworkRetries = batchMode ? Math.max(retries, 2) : retries;
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), deadlineMs);
    let backoffMs = 450 * 2 ** attempt + Math.floor(Math.random() * 250);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });

      if (response.ok) {
        const json = (await response.json()) as T & { error?: boolean; reason?: string };
        if (json?.error === true) {
          throw new UpstreamError(`Open-Meteo API error: ${json.reason ?? 'Unknown upstream error'}`);
        }
        return json;
      }

      if (batchMode && response.status === 429) {
        const delay = parseRetryAfterMs(response.headers.get('retry-after')) ||
          BATCH_RATE_LIMIT_BACKOFF_MS;
        if (delay > MAX_BATCH_BACKOFF_MS || attempt >= retries) {
          throw new BatchRateLimitError(delay);
        }
        backoffMs = delay;
        console.warn(`[weatherApi] HTTP 429. Retrying once in ${Math.ceil(delay / 1000)}s.`);
      } else {
        const body = await response.json().catch(() => null) as { reason?: string } | null;
        const reason = body?.reason ? `: ${body.reason}` : '';
        const message = `Open-Meteo request failed (HTTP ${response.status}${reason})`;
        if (response.status < 500) throw new UpstreamError(message);
        throw new Error(message);
      }
    } catch (error) {
      if (error instanceof BatchRateLimitError || error instanceof UpstreamError) throw error;
      const timeout = controller.signal.aborted ||
        (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
      if (attempt >= maxNetworkRetries || (timeout && !batchMode)) {
        if (timeout) throw new Error(`Open-Meteo request timed out after ${deadlineMs}ms`);
        throw error;
      }
    } finally {
      globalThis.clearTimeout(timer);
    }
    await sleep(backoffMs);
  }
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
  forecastDays: number,
  retryOptions: FetchJsonOptions,
): Promise<OpenMeteoPointResponse[]> {
  const { latParam, lonParam } = buildCoordinateQuery(coords);
  const hourly = model === 'gfs' ? GFS_HOURLY_QUERY : ECMWF_HOURLY_QUERY;
  const url = buildOpenMeteoUrl(
    model,
    `latitude=${latParam}&longitude=${lonParam}` +
      `&hourly=${hourly}&forecast_days=${forecastDays}&timezone=auto&timeformat=unixtime&wind_speed_unit=ms`,
  );

  const raw = await fetchJsonWithRetry<
    OpenMeteoPointResponse | OpenMeteoPointResponse[]
  >(url, retryOptions);

  const points = normalizePointArray(raw);
  if (points.length !== coords.length || points.some((p) =>
    !p?.hourly?.time?.length || !p.hourly.temperature_2m?.length || !p.hourly.cloud_cover?.length
  )) {
    throw new Error(`Incomplete ${model} weather data for ${coords.length} points`);
  }
  return points;
}

async function fetchCamsRay(
  coords: readonly RayCoordinate[],
  forecastDays: number,
  batchMode: boolean,
): Promise<OpenMeteoPointResponse[] | null> {
  const { latParam, lonParam } = buildCoordinateQuery(coords);
  const url = buildOpenMeteoUrl(
    'cams',
    `latitude=${latParam}&longitude=${lonParam}` +
      `&hourly=${CAMS_HOURLY_QUERY}&forecast_days=${forecastDays}&timezone=auto&timeformat=unixtime`,
  );

  try {
    const raw = await fetchJsonWithRetry<
      OpenMeteoPointResponse | OpenMeteoPointResponse[]
    >(url, {
      timeoutMs: 16_000,
      retries: 1,
      batchMode,
    });
    return normalizePointArray(raw);
  } catch (error) {
    if (error instanceof BatchRateLimitError) throw error;
    if (batchMode) {
      console.warn('[weatherApi] CAMS unavailable. Using the default aerosol estimate.');
    }
    return null;
  }
}

/**
 * Resolves an immediate zero-API timezone/elevation estimate before the main
 * `timezone=auto` model batch runs; exact timezone, UTC offset, and elevation
 * are then updated from the primary model's origin point response.
 */
function resolveInitialTimezoneMeta(
  location: LocationPoint,
  lat: number,
  lon: number,
  nowMs: number,
): { timezone: string; utcOffsetSeconds: number; elevationM: number } {
  const metaKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = timezoneMetaCache.get(metaKey);
  if (cached && nowMs - cached.savedAtMs < TZ_META_TTL_MS) {
    return {
      timezone: cached.timezone,
      utcOffsetSeconds: cached.utcOffsetSeconds,
      elevationM: location.elevationM ?? cached.elevationM,
    };
  }

  if (location.timezone) {
    const computedOffset = computeIanaUtcOffsetSeconds(
      location.timezone,
      nowMs,
    );
    if (computedOffset !== null) {
      return {
        timezone: location.timezone,
        utcOffsetSeconds: computedOffset,
        elevationM: location.elevationM ?? 0,
      };
    }
  }

  const rawOffset = Math.round(lon / 15) * 3600;
  const fallbackOffset = rawOffset === 0 ? 0 : rawOffset;
  return {
    timezone: location.timezone ?? formatFallbackTimezone(fallbackOffset),
    utcOffsetSeconds: fallbackOffset,
    elevationM: location.elevationM ?? 0,
  };
}

function buildCombinedRayBatch(
  lat: number,
  lon: number,
  sunriseAz: number,
  sunsetAz: number,
  distancesKm: readonly number[],
): RayBatchPlan {
  const sunriseCoords = computeRayPathCoordinates(
    lat,
    lon,
    sunriseAz,
    distancesKm,
  );
  const sunsetCoords = computeRayPathCoordinates(
    lat,
    lon,
    sunsetAz,
    distancesKm,
  );

  const sunriseOriginIdx = sunriseCoords.findIndex((c) => c.distanceKm === 0);
  const combinedCoords: RayCoordinate[] = [...sunriseCoords];
  for (let i = 0; i < sunsetCoords.length; i++) {
    if (sunsetCoords[i].distanceKm === 0 && sunriseOriginIdx >= 0) continue;
    combinedCoords.push(sunsetCoords[i]);
  }

  const split = (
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

  return {
    sunriseCoords,
    sunsetCoords,
    combinedCoords,
    sunriseOriginIdx,
    split,
  };
}

function alignPointsByDistance(
  targetCoords: readonly RayCoordinate[],
  sourceCoords: readonly RayCoordinate[],
  sourcePoints: readonly OpenMeteoPointResponse[] | null,
): OpenMeteoPointResponse[] | null {
  if (!sourcePoints || sourcePoints.length === 0) return null;
  if (targetCoords === sourceCoords && sourcePoints.length >= targetCoords.length) {
    return [...sourcePoints];
  }
  return targetCoords.map((target) => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < sourceCoords.length; i++) {
      const diff = Math.abs(sourceCoords[i].distanceKm - target.distanceKm);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return sourcePoints[bestIdx] ?? sourcePoints[0];
  });
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function interpolateWindVector(
  speedLo: number,
  dirLo: number,
  speedHi: number,
  dirHi: number,
  t: number,
): { speedMs: number; dirDeg: number } {
  const degToRad = Math.PI / 180;
  const uLo = -speedLo * Math.sin(dirLo * degToRad);
  const vLo = -speedLo * Math.cos(dirLo * degToRad);
  const uHi = -speedHi * Math.sin(dirHi * degToRad);
  const vHi = -speedHi * Math.cos(dirHi * degToRad);
  const u = uLo + (uHi - uLo) * t;
  const v = vLo + (vHi - vLo) * t;
  const speedMs = Math.hypot(u, v);
  const dirDeg =
    speedMs > 1e-4
      ? ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360
      : t < 0.5
        ? dirLo
        : dirHi;
  return { speedMs, dirDeg };
}

function cloneColumnAtCoord(
  col: AtmosphericColumn,
  distanceKm: number,
  lat: number,
  lon: number,
): AtmosphericColumn {
  return {
    ...col,
    distanceKm,
    lat,
    lon,
    levels: col.levels.map((lv) => ({ ...lv })),
  };
}

function interpolateColumnPair(
  lo: AtmosphericColumn,
  hi: AtmosphericColumn,
  t: number,
  distanceKm: number,
  lat: number,
  lon: number,
): AtmosphericColumn {
  const temp2m = lerpScalar(lo.temp2m, hi.temp2m, t);
  const rh2m = clamp(lerpScalar(lo.rh2m, hi.rh2m, t), 0, 100);
  const dewPoint2m = Math.min(lerpScalar(lo.dewPoint2m, hi.dewPoint2m, t), temp2m);
  const wind10 = interpolateWindVector(
    lo.windSpeed10m,
    lo.windDir10m,
    hi.windSpeed10m,
    hi.windDir10m,
    t,
  );

  const levels: PressureSample[] = lo.levels.map((lvLo, idx) => {
    const lvHi =
      hi.levels[idx]?.pressureHpa === lvLo.pressureHpa
        ? hi.levels[idx]
        : (hi.levels.find((l) => l.pressureHpa === lvLo.pressureHpa) ?? lvLo);
    const tempC = lerpScalar(lvLo.tempC, lvHi.tempC, t);
    const rh = clamp(lerpScalar(lvLo.rh, lvHi.rh, t), 0, 100);
    const dewPointC = Math.min(lerpScalar(lvLo.dewPointC, lvHi.dewPointC, t), tempC);
    const wind = interpolateWindVector(
      lvLo.windSpeedMs,
      lvLo.windDirDeg,
      lvHi.windSpeedMs,
      lvHi.windDirDeg,
      t,
    );
    return {
      pressureHpa: lvLo.pressureHpa,
      altitudeKm: lerpScalar(lvLo.altitudeKm, lvHi.altitudeKm, t),
      tempC,
      dewPointC,
      rh,
      cloudCover: clamp(lerpScalar(lvLo.cloudCover, lvHi.cloudCover, t), 0, 100),
      windSpeedMs: wind.speedMs,
      windDirDeg: wind.dirDeg,
    };
  });

  return {
    distanceKm,
    lat,
    lon,
    elevationM: lerpScalar(lo.elevationM, hi.elevationM, t),
    temp2m,
    rh2m,
    dewPoint2m,
    cloudTotal: clamp(lerpScalar(lo.cloudTotal, hi.cloudTotal, t), 0, 100),
    cloudLow: clamp(lerpScalar(lo.cloudLow, hi.cloudLow, t), 0, 100),
    cloudMid: clamp(lerpScalar(lo.cloudMid, hi.cloudMid, t), 0, 100),
    cloudHigh: clamp(lerpScalar(lo.cloudHigh, hi.cloudHigh, t), 0, 100),
    visibilityM: clamp(lerpScalar(lo.visibilityM, hi.visibilityM, t), 100, 100_000),
    precipMm: Math.max(0, lerpScalar(lo.precipMm, hi.precipMm, t)),
    cape: Math.max(0, lerpScalar(lo.cape, hi.cape, t)),
    pblHeightM: clamp(lerpScalar(lo.pblHeightM, hi.pblHeightM, t), 100, 5000),
    windSpeed10m: wind10.speedMs,
    windDir10m: wind10.dirDeg,
    aod550: clamp(lerpScalar(lo.aod550, hi.aod550, t), 0.01, 4.0),
    dustUgM3: Math.max(0, lerpScalar(lo.dustUgM3, hi.dustUgM3, t)),
    pm25UgM3: Math.max(0, lerpScalar(lo.pm25UgM3, hi.pm25UgM3, t)),
    pm10UgM3: Math.max(0, lerpScalar(lo.pm10UgM3, hi.pm10UgM3, t)),
    levels,
  };
}

/**
 * Smoothly interpolates sampled ray columns (9-point standard, 7-point lite, or
 * 3-point micro) onto the standard 16-point `RAY_SAMPLE_DISTANCES_KM` grid
 * (`-100..650 km`) with exact great-circle `destinationPoint` coordinates and
 * clean edge clamping.
 */
function interpolateColumnsToRayGrid(
  sampledColumns: readonly AtmosphericColumn[],
  observerLat: number,
  observerLon: number,
  azimuthDeg: number,
  targetDistancesKm: readonly number[] = RAY_SAMPLE_DISTANCES_KM,
): AtmosphericColumn[] {
  if (sampledColumns.length === 0) return [];
  const sorted = [...sampledColumns].sort((a, b) => a.distanceKm - b.distanceKm);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  return targetDistancesKm.map((distKm) => {
    const pt = destinationPoint(observerLat, observerLon, azimuthDeg, distKm);
    const lat = Number(pt.lat.toFixed(4));
    const lon = Number(pt.lon.toFixed(4));

    if (sorted.length === 1 || distKm <= first.distanceKm) {
      return cloneColumnAtCoord(first, distKm, lat, lon);
    }
    if (distKm >= last.distanceKm) {
      return cloneColumnAtCoord(last, distKm, lat, lon);
    }

    for (let i = 0; i < sorted.length - 1; i++) {
      const lo = sorted[i];
      const hi = sorted[i + 1];
      if (Math.abs(lo.distanceKm - distKm) < 1e-6) {
        return cloneColumnAtCoord(lo, distKm, lat, lon);
      }
      if (Math.abs(hi.distanceKm - distKm) < 1e-6) {
        return cloneColumnAtCoord(hi, distKm, lat, lon);
      }
      if (distKm > lo.distanceKm && distKm < hi.distanceKm) {
        const span = Math.max(1e-6, hi.distanceKm - lo.distanceKm);
        const t = (distKm - lo.distanceKm) / span;
        return interpolateColumnPair(lo, hi, t, distKm, lat, lon);
      }
    }

    return cloneColumnAtCoord(last, distKm, lat, lon);
  });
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

async function searchNominatimFallback(
  query: string,
  locale: Locale,
  geocodingLang: string,
  preloadedMatches: readonly LocationPoint[],
): Promise<LocationPoint[]> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    NOMINATIM_TIMEOUT_MS,
  );

  try {
    const url =
      `${NOMINATIM_SEARCH_ENDPOINT}?format=json&limit=5&addressdetails=1` +
      `&q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'Accept-Language': geocodingLang,
      },
    });
    if (!response.ok) return [];

    const items = (await response.json()) as unknown;
    if (!Array.isArray(items)) return [];

    const japanRemote: LocationPoint[] = [];
    const otherRemote: LocationPoint[] = [];
    const accepted: LocationPoint[] = [];

    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as NominatimSearchItem;
      const parsedLat = Number.parseFloat(item.lat ?? '');
      const parsedLon = Number.parseFloat(item.lon ?? '');
      if (
        !Number.isFinite(parsedLat) ||
        !Number.isFinite(parsedLon) ||
        Math.abs(parsedLat) > 90 ||
        Math.abs(parsedLon) > 180
      ) {
        continue;
      }

      const lat = Number(clampLatitude(parsedLat).toFixed(4));
      const lon = Number(normalizeLongitude(parsedLon).toFixed(4));

      const isDuplicate =
        preloadedMatches.some(
          (p) => haversineDistanceKm(p.lat, p.lon, lat, lon) <= 15,
        ) ||
        accepted.some((p) => haversineDistanceKm(p.lat, p.lon, lat, lon) <= 15);
      if (isDuplicate) continue;

      const addr = item.address;
      const name =
        item.name?.trim() ||
        addr?.city?.trim() ||
        addr?.town?.trim() ||
        addr?.village?.trim() ||
        addr?.municipality?.trim() ||
        addr?.hamlet?.trim() ||
        addr?.suburb?.trim() ||
        addr?.county?.trim() ||
        item.display_name?.split(',')[0]?.trim() ||
        '';
      if (!name) continue;

      const rawAdmin =
        addr?.state?.trim() ||
        addr?.province?.trim() ||
        addr?.region?.trim() ||
        addr?.county?.trim() ||
        undefined;
      const admin = rawAdmin && rawAdmin !== name ? rawAdmin : undefined;
      const country = addr?.country?.trim() || undefined;
      const isJapan =
        addr?.country_code?.toLowerCase() === 'jp' ||
        country === 'Japan' ||
        country === '日本';

      const point: LocationPoint = {
        name,
        nameZh: locale === 'zh' ? name : undefined,
        admin,
        country,
        lat,
        lon,
        isPreloaded: false,
      };

      accepted.push(point);
      if (isJapan) {
        japanRemote.push(point);
      } else {
        otherRemote.push(point);
      }
    }

    return [...japanRemote, ...otherRemote];
  } catch {
    return [];
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Searches preloaded Japan-first catalog instantaneously first, then merges
 * deduplicated Open-Meteo Geocoding results (favoring Japanese matches),
 * falling back to OpenStreetMap Nominatim when Open-Meteo Geocoding fails or
 * returns 0 results for queries of length >= 2. Never throws.
 */
export async function searchLocations(
  query: string,
  locale: Locale = 'en',
): Promise<LocationPoint[]> {
  try {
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
    let openMeteoFailed = false;
    let openMeteoRawCount = 0;

    try {
      const data = await fetchJsonWithRetry<OpenMeteoGeocodingResponse>(url, {
        timeoutMs: 8000,
        retries: 1,
      });
      if (data && Array.isArray(data.results)) {
        openMeteoRawCount = data.results.length;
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
            country:
              typeof item.country === 'string' ? item.country : undefined,
            lat,
            lon,
            elevationM:
              typeof item.elevation === 'number' &&
              Number.isFinite(item.elevation)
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
      openMeteoFailed = true;
    }

    if ((openMeteoFailed || openMeteoRawCount === 0) && trimmed.length >= 2) {
      remoteMatches = await searchNominatimFallback(
        trimmed,
        locale,
        geocodingLang,
        preloadedMatches,
      );
    }

    return [...preloadedMatches.slice(0, 8), ...remoteMatches].slice(0, 10);
  } catch {
    return [];
  }
}

/** Clear the user's local weather data without touching saved preferences. */
export async function clearForecastCache(): Promise<void> {
  clearSnapshotMemoryCache();
  timezoneMetaCache.clear();
  await clearLocalForecastCache();
}

export interface FetchFullForecastOptions {
  forceLive?: boolean;
  /** Lightweight single-model + 7-distance (13 unique coords) fetch for custom locations. */
  lightweight?: boolean;
  /** Invoked only when the request needs upstream weather data. */
  beforeLiveFetch?: () => void;
  onLiveFetchComplete?: () => void;
}

/** A request in progress can also serve another click near the same location. */
function findPendingRequest(
  location: LocationPoint,
  model: WeatherModel,
  dual: boolean,
  forceLive: boolean,
): ForecastRequest | undefined {
  const slot = getSlotEpochKey();
  let nearest: ForecastRequest | undefined;
  let radius = forceLive ? 0 : LIVE_CACHE_RADIUS_KM;
  for (const request of inFlightForecasts) {
    if (request.slot !== slot || request.forceLive !== forceLive ||
        request.model !== model || request.dual !== dual) continue;
    const origin = request.location;
    if (origin.timezone && location.timezone && origin.timezone !== location.timezone) continue;
    const distance = haversineDistanceKm(location.lat, location.lon, origin.lat, origin.lon);
    if (distance <= radius) {
      nearest = request;
      radius = distance;
    }
  }
  return nearest;
}

/** Preloaded city -> dated local cache -> live weather, with a single writer per location. */
export async function fetchFullForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  includeAlternateModel = true,
  options: FetchFullForecastOptions = {},
): Promise<FullForecastBundle> {
  const forceLive = Boolean(options.forceLive);
  const lightweight = Boolean(options.lightweight);
  const dual = !lightweight && includeAlternateModel;
  if (!forceLive) {
    const snapshot = await tryLoadPreloadedForecast(location, activeModel);
    if (snapshot) return snapshot;
    const cached = await readForecastCache(location, activeModel, dual);
    if (cached) return cached;
    const shared = await fetchSharedForecastCache(location, activeModel, dual);
    if (shared) return shared;
  }

  const pending = findPendingRequest(location, activeModel, dual, forceLive);
  if (pending) {
    const result = await pending.promise;
    const adapt = result.location.lat !== location.lat || result.location.lon !== location.lon;
    const reproject = (list: EventForecast[]) => prepareForecastEvents(
      list, location, result.timezone, result.utcOffsetSeconds, adapt,
    );
    return {
      ...result,
      location: {
        ...location,
        timezone: result.timezone,
        elevationM: location.elevationM ?? result.location.elevationM,
      },
      events: reproject(result.events),
      alternateModelEvents: result.alternateModelEvents && reproject(result.alternateModelEvents),
    };
  }

  const loadLive = async (): Promise<FullForecastBundle> => {
    options.beforeLiveFetch?.();
    const serverBundle = await fetchLiveViaSharedServer(
      location,
      activeModel,
      lightweight,
      dual,
      forceLive,
    );
    const bundle =
      serverBundle ??
      (await fetchWeather(
        location,
        activeModel,
        lightweight ? 'lite' : dual ? 'dual' : 'single',
      ));
    if (!serverBundle || bundle.source !== 'cached_live') {
      options.onLiveFetchComplete?.();
    }
    await writeForecastCache(bundle);
    const visible = (list: EventForecast[]) => prepareForecastEvents(
      list, location, bundle.timezone, bundle.utcOffsetSeconds, false,
    );
    return {
      ...bundle,
      events: visible(bundle.events),
      alternateModelEvents: bundle.alternateModelEvents && visible(bundle.alternateModelEvents),
    };
  };

  const slot = getSlotEpochKey();
  const load = async (): Promise<FullForecastBundle> => {
    // Another tab may finish the same lookup while this one is waiting.
    if (!forceLive && typeof navigator !== 'undefined' && navigator.locks) {
      const cell = `${location.lat.toFixed(1)},${location.lon.toFixed(1)}`;
      return navigator.locks.request(`rosysky:${slot}:${cell}`, async () =>
        (await readForecastCache(location, activeModel, dual)) ?? loadLive(),
      );
    }
    return loadLive();
  };
  const request = { location, model: activeModel, dual, forceLive, slot, promise: load() };
  inFlightForecasts.add(request);
  try {
    return await request.promise;
  } finally {
    inFlightForecasts.delete(request);
  }
}

/** Builds the raw forecast, including one reserve day when local midnight can intervene. */
async function fetchWeather(
  location: LocationPoint,
  activeModel: WeatherModel,
  mode: 'batch' | 'dual' | 'single' | 'lite',
): Promise<FullForecastBundle> {
  const batchMode = mode === 'batch';
  const lightweight = mode === 'lite';
  const effectiveIncludeAlternate = batchMode || mode === 'dual';
  const lat = clampLatitude(location.lat);
  const lon = normalizeLongitude(location.lon);
  const alternateModel: WeatherModel = activeModel === 'gfs' ? 'ecmwf' : 'gfs';
  const nowMs = Date.now();
  const initialMeta = resolveInitialTimezoneMeta(location, lat, lon, nowMs);
  const nextScheduledUpdateMs = getNextRefreshTimestampMs(nowMs);
  const localDay = (ms: number) => getLocalDateISO(ms, initialMeta.utcOffsetSeconds, 0);
  const reserveDay = batchMode || !location.timezone ||
    localDay(nowMs) !== localDay(nextScheduledUpdateMs - 1);
  const forecastDays = reserveDay ? 4 : 3;

  // Compute preliminary Day 1 sunrise/sunset azimuths (solar azimuth varies <0.6° across 3 days).
  const prelimDay1ISO = getLocalDateISO(
    nowMs,
    initialMeta.utcOffsetSeconds,
    1,
  );
  const prelimSunrise = computeSolarEvent(
    lat,
    lon,
    prelimDay1ISO,
    1,
    'sunrise',
    initialMeta.utcOffsetSeconds,
  );
  const prelimSunset = computeSolarEvent(
    lat,
    lon,
    prelimDay1ISO,
    1,
    'sunset',
    initialMeta.utcOffsetSeconds,
  );

  const sunriseAz = Number.isFinite(prelimSunrise.azimuthDeg)
    ? prelimSunrise.azimuthDeg
    : 90;
  const sunsetAz = Number.isFinite(prelimSunset.azimuthDeg)
    ? prelimSunset.azimuthDeg
    : 270;

  // The public batch uses 13 coordinates per model (~113 weighted calls/city).
  // Both models are interpolated onto the same 16-column output grid.
  const baseDistances = lightweight || (batchMode && !getOpenMeteoApiKey())
    ? LITE_RAY_DISTANCES_KM
    : FETCH_RAY_DISTANCES_KM;
  const basePlan = buildCombinedRayBatch(
    lat,
    lon,
    sunriseAz,
    sunsetAz,
    baseDistances,
  );

  let primaryPlan: RayBatchPlan = basePlan;

  const fetchPrimaryWithMicroFallback = async (): Promise<
    OpenMeteoPointResponse[]
  > => {
    try {
      return await fetchModelRay(activeModel, basePlan.combinedCoords, forecastDays, {
        timeoutMs: 22_000,
        retries: 1,
        batchMode,
      });
    } catch (err) {
      if (batchMode || !isRateLimitOrTimeoutError(err)) {
        throw err;
      }
      const microPlan = buildCombinedRayBatch(
        lat,
        lon,
        sunriseAz,
        sunsetAz,
        MICRO_RAY_DISTANCES_KM,
      );
      primaryPlan = microPlan;
      return await fetchModelRay(activeModel, microPlan.combinedCoords, forecastDays, {
        timeoutMs: 18_000,
        retries: 0,
      });
    }
  };

  // Step C: Fetch primary model, CAMS Air Quality, and optional alternate model.
  let primaryAll: OpenMeteoPointResponse[];
  let camsAll: OpenMeteoPointResponse[] | null;
  let altAll: OpenMeteoPointResponse[] | null;

  if (batchMode) {
    primaryAll = await fetchPrimaryWithMicroFallback();
    await sleep(BATCH_WAVE_DELAY_MS);
    camsAll = await fetchCamsRay(basePlan.combinedCoords, forecastDays, batchMode);
    await sleep(BATCH_WAVE_DELAY_MS);
    altAll = await fetchModelRay(alternateModel, basePlan.combinedCoords, forecastDays, { batchMode });
  } else {
    [primaryAll, camsAll, altAll] = await Promise.all([
      fetchPrimaryWithMicroFallback(),
      fetchCamsRay(basePlan.combinedCoords, forecastDays, batchMode),
      effectiveIncludeAlternate
        ? fetchModelRay(alternateModel, basePlan.combinedCoords, forecastDays, {
            timeoutMs: 22_000,
            retries: 1,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
  }

  const primarySplit = primaryPlan.split(primaryAll);
  const camsSplit = basePlan.split(camsAll);
  const altSplit = basePlan.split(altAll);
  const primarySunrise = primarySplit.sunrise ?? primaryAll;
  const primarySunset = primarySplit.sunset ?? primaryAll;
  const camsSunriseBase = camsSplit.sunrise;
  const camsSunsetBase = camsSplit.sunset;
  const altSunrise = altSplit.sunrise;
  const altSunset = altSplit.sunset;

  // Resolve authoritative timezone, UTC offset, and elevation from the observer origin point.
  const primaryOrigin =
    primarySunrise[
      primaryPlan.sunriseOriginIdx >= 0 ? primaryPlan.sunriseOriginIdx : 0
    ] ?? primarySunrise[0];

  const utcOffsetSeconds =
    typeof primaryOrigin?.utc_offset_seconds === 'number' &&
    Number.isFinite(primaryOrigin.utc_offset_seconds)
      ? primaryOrigin.utc_offset_seconds
      : initialMeta.utcOffsetSeconds;
  const timezone =
    typeof primaryOrigin?.timezone === 'string' &&
    primaryOrigin.timezone.length > 0
      ? primaryOrigin.timezone
      : initialMeta.timezone;
  const elevationM =
    typeof primaryOrigin?.elevation === 'number' &&
    Number.isFinite(primaryOrigin.elevation)
      ? primaryOrigin.elevation
      : initialMeta.elevationM;

  timezoneMetaCache.set(`${lat.toFixed(2)},${lon.toFixed(2)}`, {
    timezone,
    utcOffsetSeconds,
    elevationM,
    savedAtMs: Date.now(),
  });

  const dayIndices: SolarEventGeometry['dayIndex'][] = reserveDay ? [0, 1, 2, 3] : [0, 1, 2];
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

  const primaryCamsSunrise = alignPointsByDistance(
    primaryPlan.sunriseCoords,
    basePlan.sunriseCoords,
    camsSunriseBase,
  );
  const primaryCamsSunset = alignPointsByDistance(
    primaryPlan.sunsetCoords,
    basePlan.sunsetCoords,
    camsSunsetBase,
  );

  const observerElevationFallback = location.elevationM ?? elevationM;

  // Step D: Build & interpolate full 16-point atmospheric columns & physical EventForecasts.
  const events: EventForecast[] = geometries.map((geometry) => {
    const isSunrise = geometry.kind === 'sunrise';
    const coords = isSunrise
      ? primaryPlan.sunriseCoords
      : primaryPlan.sunsetCoords;
    const wxPoints = isSunrise ? primarySunrise : primarySunset;
    const camsPoints = isSunrise ? primaryCamsSunrise : primaryCamsSunset;

    const sampledColumns = buildColumnsForEvent(
      activeModel,
      coords,
      wxPoints,
      camsPoints,
      geometry.eventTimestampMs,
      observerElevationFallback,
    );
    const columns = interpolateColumnsToRayGrid(
      sampledColumns,
      lat,
      lon,
      geometry.azimuthDeg,
    );
    return buildEventForecast(activeModel, geometry, columns, utcOffsetSeconds);
  });

  let alternateModelEvents: EventForecast[] | undefined;
  if (effectiveIncludeAlternate && altSunrise && altSunset) {
    alternateModelEvents = geometries.map((geometry) => {
      const isSunrise = geometry.kind === 'sunrise';
      const coords = isSunrise
        ? basePlan.sunriseCoords
        : basePlan.sunsetCoords;
      const wxPoints = isSunrise ? altSunrise : altSunset;
      const camsPoints = isSunrise ? camsSunriseBase : camsSunsetBase;

      const sampledColumns = buildColumnsForEvent(
        alternateModel,
        coords,
        wxPoints,
        camsPoints,
        geometry.eventTimestampMs,
        observerElevationFallback,
      );
      const columns = interpolateColumnsToRayGrid(
        sampledColumns,
        lat,
        lon,
        geometry.azimuthDeg,
      );
      return buildEventForecast(
        alternateModel,
        geometry,
        columns,
        utcOffsetSeconds,
      );
    });
  }

  // A fetch finishing across a boundary must not stamp old data with the new slot.
  const bundle: FullForecastBundle = {
    location: {
      ...location,
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      timezone,
      elevationM: location.elevationM ?? elevationM,
    },
    generatedAtMs: nowMs,
    timezone,
    utcOffsetSeconds,
    activeModel,
    events,
    alternateModelEvents,
    source: lightweight ? 'live_lite' : 'live',
    ...(lightweight ? { isLightweightLive: true } : {}),
    nextScheduledUpdateMs,
  };

  return bundle;
}

/**
 * Server-only helper that fetches a live forecast directly from Open-Meteo
 * so server.js can validate and persist shared slot cache entries without
 * accepting untrusted client-uploaded forecast payloads.
 */
export async function fetchServerLiveForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  mode: 'dual' | 'single' | 'lite',
): Promise<FullForecastBundle> {
  return fetchWeather(location, activeModel, mode);
}

/**
 * Fetches live dual-model (GFS + ECMWF IFS + CAMS) forecast data for a catalog
 * city and packages it as a `PreloadedCitySnapshot` ready for JSON serialization
 * by `scripts/generate-snapshots.ts`.
 */
export async function fetchLiveCitySnapshotData(
  location: LocationPoint,
): Promise<PreloadedCitySnapshot> {
  const bundle = await fetchWeather(location, 'gfs', 'batch');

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
    version: 2,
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
