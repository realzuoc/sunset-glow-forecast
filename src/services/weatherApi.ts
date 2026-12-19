import {
  PRESSURE_LEVELS,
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

const GFS_ENDPOINT = 'https://api.open-meteo.com/v1/gfs';
const ECMWF_ENDPOINT = 'https://api.open-meteo.com/v1/ecmwf';
const CAMS_ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const GEOCODING_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';

const CACHE_TTL_MS = 15 * 60 * 1000;
const TZ_META_TTL_MS = 60 * 60 * 1000;
const SESSION_CACHE_PREFIX = 'rosysky:forecast:v2:';
const MAX_MEMORY_CACHE_ENTRIES = 24;

const GFS_SURFACE_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'dew_point_2m',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'visibility',
  'precipitation',
  'cape',
  'boundary_layer_height',
  'wind_speed_10m',
  'wind_direction_10m',
] as const;

const ECMWF_SURFACE_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'dew_point_2m',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'precipitation',
  'cape',
  'wind_speed_10m',
  'wind_direction_10m',
] as const;

const GFS_HOURLY_QUERY = [
  ...GFS_SURFACE_VARS,
  ...PRESSURE_LEVELS.flatMap((p) => [
    `relative_humidity_${p}hPa`,
    `cloud_cover_${p}hPa`,
    `temperature_${p}hPa`,
    `geopotential_height_${p}hPa`,
    `wind_speed_${p}hPa`,
    `wind_direction_${p}hPa`,
  ]),
].join(',');

const ECMWF_HOURLY_QUERY = [
  ...ECMWF_SURFACE_VARS,
  ...PRESSURE_LEVELS.flatMap((p) => [
    `relative_humidity_${p}hPa`,
    `temperature_${p}hPa`,
    `geopotential_height_${p}hPa`,
    `wind_speed_${p}hPa`,
    `wind_direction_${p}hPa`,
  ]),
].join(',');

const CAMS_HOURLY_QUERY = [
  'aerosol_optical_depth',
  'dust',
  'pm2_5',
  'pm10',
].join(',');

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
  admin1?: string;
}

interface OpenMeteoGeocodingResponse {
  results?: OpenMeteoGeocodingItem[];
  error?: boolean;
  reason?: string;
}

interface CachedForecastEntry {
  savedAtMs: number;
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

async function fetchJsonWithRetry<T>(
  url: string,
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 18_000;
  const retries = options.retries ?? 2;
  let lastError: Error = new Error('Network request failed');

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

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

        const retryable = response.status === 429 || response.status >= 500;
        lastError = new Error(`Open-Meteo request failed (${reason})`);
        if (retryable && attempt < retries) {
          const backoffMs = 450 * 2 ** attempt + Math.floor(Math.random() * 250);
          await sleep(backoffMs);
          continue;
        }
        throw lastError;
      }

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
    } catch (err) {
      const isAbort =
        err instanceof DOMException && err.name === 'AbortError';
      lastError = isAbort
        ? new Error(`Open-Meteo request timed out after ${timeoutMs}ms`)
        : err instanceof Error
          ? err
          : new Error(String(err));

      if (attempt < retries) {
        const backoffMs = 450 * 2 ** attempt + Math.floor(Math.random() * 250);
        await sleep(backoffMs);
        continue;
      }
      throw lastError;
    } finally {
      globalThis.clearTimeout(timer);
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
  const endpoint = model === 'gfs' ? GFS_ENDPOINT : ECMWF_ENDPOINT;
  const hourly = model === 'gfs' ? GFS_HOURLY_QUERY : ECMWF_HOURLY_QUERY;
  const url =
    `${endpoint}?latitude=${latParam}&longitude=${lonParam}` +
    `&hourly=${hourly}&forecast_days=4&timezone=auto&timeformat=unixtime&wind_speed_unit=ms`;

  const raw = await fetchJsonWithRetry<
    OpenMeteoPointResponse | OpenMeteoPointResponse[]
  >(url, { timeoutMs: 22_000, retries: 2 });

  return normalizePointArray(raw);
}

async function fetchCamsRay(
  coords: readonly RayCoordinate[],
): Promise<OpenMeteoPointResponse[] | null> {
  const { latParam, lonParam } = buildCoordinateQuery(coords);
  const url =
    `${CAMS_ENDPOINT}?latitude=${latParam}&longitude=${lonParam}` +
    `&hourly=${CAMS_HOURLY_QUERY}&forecast_days=4&timezone=auto&timeformat=unixtime`;

  try {
    const raw = await fetchJsonWithRetry<
      OpenMeteoPointResponse | OpenMeteoPointResponse[]
    >(url, { timeoutMs: 16_000, retries: 1 });
    return normalizePointArray(raw);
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

  const fallbackOffset = Math.round(lon / 15) * 3600;
  const fallbackTz = location.timezone ?? formatFallbackTimezone(fallbackOffset);
  const fallbackElev = location.elevationM ?? 0;

  try {
    const url =
      `${GFS_ENDPOINT}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&hourly=temperature_2m&forecast_days=1&timezone=auto&timeformat=unixtime`;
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

    const visibilityM =
      model === 'gfs'
        ? clamp(sampleScalar(wxHourly?.visibility, wxBracket, 20_000), 100, 100_000)
        : 20_000;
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
      sampleScalar(camsHourly?.pm10, camsBracket, 20),
    );

    const levels: PressureSample[] = PRESSURE_LEVELS.map((pressureHpa) => {
      const stdAltKm = STANDARD_PRESSURE_ALTITUDE_KM[pressureHpa];
      const geopotM = sampleScalar(
        wxHourly?.[`geopotential_height_${pressureHpa}hPa`],
        wxBracket,
        stdAltKm * 1000,
      );
      const altitudeKm =
        Number.isFinite(geopotM) && geopotM > -500 && geopotM < 25_000
          ? geopotM / 1000
          : stdAltKm;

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

      const windSpeedMs = Math.max(
        0,
        sampleScalar(
          wxHourly?.[`wind_speed_${pressureHpa}hPa`],
          wxBracket,
          windSpeed10m,
        ),
      );
      const windDirDeg = sampleAngleDeg(
        wxHourly?.[`wind_direction_${pressureHpa}hPa`],
        wxBracket,
        windDir10m,
      );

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
): string {
  return `${lat.toFixed(2)},${lon.toFixed(2)},${activeModel}`;
}

function readCachedForecast(
  key: string,
  requireAlternate: boolean,
): FullForecastBundle | null {
  const now = Date.now();
  const mem = memoryForecastCache.get(key);
  if (mem) {
    if (now - mem.savedAtMs < CACHE_TTL_MS) {
      if (!requireAlternate || Boolean(mem.bundle.alternateModelEvents)) {
        return mem.bundle;
      }
    } else {
      memoryForecastCache.delete(key);
    }
  }

  try {
    if (typeof globalThis.sessionStorage === 'undefined') return null;
    const raw = globalThis.sessionStorage.getItem(SESSION_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedForecastEntry;
    if (
      !parsed ||
      typeof parsed.savedAtMs !== 'number' ||
      now - parsed.savedAtMs >= CACHE_TTL_MS ||
      !parsed.bundle ||
      !Array.isArray(parsed.bundle.events)
    ) {
      globalThis.sessionStorage.removeItem(SESSION_CACHE_PREFIX + key);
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

function writeCachedForecast(key: string, bundle: FullForecastBundle): void {
  const entry: CachedForecastEntry = {
    savedAtMs: Date.now(),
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
    if (typeof globalThis.sessionStorage === 'undefined') return;
    const storageKey = SESSION_CACHE_PREFIX + key;
    const payload = JSON.stringify(entry);
    try {
      globalThis.sessionStorage.setItem(storageKey, payload);
    } catch {
      // Evict older forecast cache entries if sessionStorage quota is tight.
      const toRemove: string[] = [];
      for (let i = 0; i < globalThis.sessionStorage.length; i++) {
        const k = globalThis.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_CACHE_PREFIX)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        globalThis.sessionStorage.removeItem(k);
      }
      globalThis.sessionStorage.setItem(storageKey, payload);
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
 * Searches global locations via Open-Meteo Geocoding API or direct lat/lon parsing.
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

  const url =
    `${GEOCODING_ENDPOINT}?name=${encodeURIComponent(trimmed)}` +
    `&count=6&language=${encodeURIComponent(locale)}&format=json`;

  try {
    const data = await fetchJsonWithRetry<OpenMeteoGeocodingResponse>(url, {
      timeoutMs: 8000,
      retries: 1,
    });
    if (!data || !Array.isArray(data.results)) {
      return [];
    }

    const mapped: LocationPoint[] = [];
    for (const item of data.results) {
      if (
        typeof item.name !== 'string' ||
        typeof item.latitude !== 'number' ||
        typeof item.longitude !== 'number'
      ) {
        continue;
      }
      mapped.push({
        name: item.name,
        nameZh: locale === 'zh' ? item.name : undefined,
        admin: typeof item.admin1 === 'string' ? item.admin1 : undefined,
        country: typeof item.country === 'string' ? item.country : undefined,
        lat: Number(item.latitude.toFixed(4)),
        lon: Number(item.longitude.toFixed(4)),
        elevationM:
          typeof item.elevation === 'number' && Number.isFinite(item.elevation)
            ? item.elevation
            : undefined,
        timezone:
          typeof item.timezone === 'string' ? item.timezone : undefined,
      });
    }
    return mapped;
  } catch {
    return [];
  }
}

/**
 * Clears in-memory and sessionStorage forecast caches.
 */
export function clearForecastCache(): void {
  memoryForecastCache.clear();
  try {
    if (typeof globalThis.sessionStorage === 'undefined') return;
    const keys: string[] = [];
    for (let i = 0; i < globalThis.sessionStorage.length; i++) {
      const k = globalThis.sessionStorage.key(i);
      if (k && k.startsWith(SESSION_CACHE_PREFIX)) {
        keys.push(k);
      }
    }
    for (const k of keys) {
      globalThis.sessionStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Fetches 3-day (6 events: Today/Tomorrow/Day+2 x Sunrise/Sunset) multi-point
 * atmospheric ray-path forecasts from Open-Meteo (GFS & ECMWF IFS) and CAMS
 * Air Quality, linearly interpolated to exact solar horizon timestamps.
 */
export async function fetchFullForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  includeAlternateModel = true,
): Promise<FullForecastBundle> {
  const lat = clampLatitude(location.lat);
  const lon = normalizeLongitude(location.lon);
  const cacheKey = makeCacheKey(lat, lon, activeModel);

  const cached = readCachedForecast(cacheKey, includeAlternateModel);
  if (cached) {
    return {
      ...cached,
      location: {
        ...cached.location,
        ...location,
        timezone: cached.timezone,
        elevationM: location.elevationM ?? cached.location.elevationM,
      },
    };
  }

  const flightKey = `${cacheKey}:${includeAlternateModel ? 'dual' : 'single'}`;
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
      RAY_SAMPLE_DISTANCES_KM,
    );
    const sunsetCoords = computeRayPathCoordinates(
      lat,
      lon,
      sunsetAz,
      RAY_SAMPLE_DISTANCES_KM,
    );

    const alternateModel: WeatherModel =
      activeModel === 'gfs' ? 'ecmwf' : 'gfs';

    // Step C: Fetch primary model, CAMS Air Quality, and optional alternate model in parallel.
    const [
      primarySunrise,
      primarySunset,
      camsSunrise,
      camsSunset,
      altSunrise,
      altSunset,
    ] = await Promise.all([
      fetchModelRay(activeModel, sunriseCoords),
      fetchModelRay(activeModel, sunsetCoords),
      fetchCamsRay(sunriseCoords),
      fetchCamsRay(sunsetCoords),
      includeAlternateModel
        ? fetchModelRay(alternateModel, sunriseCoords).catch(() => null)
        : Promise.resolve(null),
      includeAlternateModel
        ? fetchModelRay(alternateModel, sunsetCoords).catch(() => null)
        : Promise.resolve(null),
    ]);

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

    const bundle: FullForecastBundle = {
      location: {
        ...location,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        timezone,
        elevationM: location.elevationM ?? elevationM,
      },
      generatedAtMs: Date.now(),
      timezone,
      utcOffsetSeconds,
      activeModel,
      events,
      alternateModelEvents,
    };

    writeCachedForecast(cacheKey, bundle);
    return bundle;
  })();

  inFlightForecasts.set(flightKey, workPromise);
  try {
    return await workPromise;
  } finally {
    inFlightForecasts.delete(flightKey);
  }
}
