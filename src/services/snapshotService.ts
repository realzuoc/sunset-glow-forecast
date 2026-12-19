import type {
  EventForecast,
  EventKind,
  FullForecastBundle,
  LocationPoint,
  PreloadedCitySnapshot,
  ProxyReferenceInfo,
  ShootBrief,
  SnapshotManifest,
  SnapshotManifestCity,
  SolarEventGeometry,
  WeatherModel,
} from '../engine/types.ts';
import {
  computeSolarEvent,
  computeSolarPosition,
  destinationPoint,
  formatLocalTimeHHMM,
} from '../engine/astronomy.ts';
import { buildShootBrief } from '../engine/meteorology.ts';
import { buildCrossSectionGrid } from '../engine/raytracer.ts';
import {
  PRELOADED_CITIES,
  findNearestPreloadedCity,
  getPreloadedCityBySlug,
  haversineDistanceKm,
} from './japanCities.ts';
import { getNextRefreshTimestampMs } from './refreshSchedule.ts';

const SNAPSHOT_MEMORY_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_FETCH_TIMEOUT_MS = 8_000;
const NEAREST_CITY_RADIUS_KM = 18;
const DEFAULT_PROXY_RADIUS_KM = 120;
const SLUG_PATTERN = /^[a-z0-9-]+$/;

interface CacheBox<T> {
  savedAtMs: number;
  data: T;
}

interface NearestStationMatch {
  slug: string;
  name: string;
  nameZh?: string;
  distanceKm: number;
}

let manifestCache: CacheBox<SnapshotManifest | null> | null = null;
let inFlightManifest: Promise<SnapshotManifest | null> | null = null;

const citySnapshotCache = new Map<
  string,
  CacheBox<PreloadedCitySnapshot | null>
>();
const inFlightCitySnapshots = new Map<
  string,
  Promise<PreloadedCitySnapshot | null>
>();

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeLongitude(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function hasFetchRuntime(): boolean {
  return typeof fetch === 'function';
}

function isBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && typeof fetch === 'function';
}

async function fetchJsonSoft<T>(url: string): Promise<T | null> {
  if (!hasFetchRuntime()) return null;

  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    SNAPSHOT_FETCH_TIMEOUT_MS,
  );

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') ?? '';
    // Guard against SPA fallback HTML responses returning 200 on missing JSON files.
    if (contentType.includes('text/html')) return null;

    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function isValidManifest(value: unknown): value is SnapshotManifest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SnapshotManifest>;
  return (
    typeof candidate.version === 'number' &&
    typeof candidate.generatedAtMs === 'number' &&
    typeof candidate.slotId === 'string' &&
    Array.isArray(candidate.cities)
  );
}

function isValidCitySnapshot(value: unknown): value is PreloadedCitySnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PreloadedCitySnapshot>;
  return (
    typeof candidate.version === 'number' &&
    typeof candidate.slug === 'string' &&
    candidate.slug.length > 0 &&
    typeof candidate.generatedAtMs === 'number' &&
    typeof candidate.slotId === 'string' &&
    typeof candidate.timezone === 'string' &&
    typeof candidate.utcOffsetSeconds === 'number' &&
    Array.isArray(candidate.gfsEvents) &&
    candidate.gfsEvents.length > 0 &&
    Boolean(candidate.location)
  );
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
    return offsetSec === 0 ? 0 : offsetSec;
  } catch {
    return null;
  }
}

function getTodayDateISOInTimezone(
  nowMs: number,
  timezone: string,
  utcOffsetSeconds: number,
): string {
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date(nowMs));

      const year = parts.find((p) => p.type === 'year')?.value;
      const month = parts.find((p) => p.type === 'month')?.value;
      const day = parts.find((p) => p.type === 'day')?.value;

      if (year && month && day) {
        return `${year}-${month}-${day}`;
      }
    } catch {
      // Fall back to fixed UTC offset below if IANA timezone is unsupported.
    }
  }

  const shifted = new Date(nowMs + utcOffsetSeconds * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDaysToDateISO(baseDateISO: string, dayOffset: number): string {
  const [yStr, mStr, dStr] = baseDateISO.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d + dayOffset));
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftClockLabel(clockLabel: string, deltaMin: number): string {
  const [hStr, mStr] = clockLabel.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) {
    return clockLabel;
  }
  const total = (((h * 60 + m + deltaMin) % 1440) + 1440) % 1440;
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

function isSnapshotFresh(snap: PreloadedCitySnapshot, nowMs: number): boolean {
  const ageMs = nowMs - snap.generatedAtMs;
  if (
    !Number.isFinite(ageMs) ||
    ageMs > SNAPSHOT_MAX_AGE_MS ||
    ageMs < -15 * 60 * 1000
  ) {
    return false;
  }

  const todayLocalISO = getTodayDateISOInTimezone(
    nowMs,
    snap.timezone,
    snap.utcOffsetSeconds,
  );

  return snap.gfsEvents.some(
    (event) => event?.geometry?.dateISO === todayLocalISO,
  );
}

function findNearestManifestCity(
  cities: readonly SnapshotManifestCity[],
  lat: number,
  lon: number,
  maxRadiusKm: number,
): { city: SnapshotManifestCity; distanceKm: number } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  let bestCity: SnapshotManifestCity | null = null;
  let bestDistanceKm = maxRadiusKm;

  for (const city of cities) {
    if (!Number.isFinite(city.lat) || !Number.isFinite(city.lon)) continue;
    const distKm = haversineDistanceKm(lat, lon, city.lat, city.lon);
    if (distKm <= bestDistanceKm) {
      bestDistanceKm = distKm;
      bestCity = city;
    }
  }

  return bestCity ? { city: bestCity, distanceKm: bestDistanceKm } : null;
}

function findNearestCatalogStation(
  lat: number,
  lon: number,
  maxRadiusKm: number,
): NearestStationMatch | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || maxRadiusKm <= 0) {
    return null;
  }

  let bestMatch: NearestStationMatch | null = null;
  let bestDistanceKm = maxRadiusKm;

  for (const city of PRELOADED_CITIES) {
    if (!city.slug) continue;
    const distKm = haversineDistanceKm(lat, lon, city.lat, city.lon);
    if (distKm <= bestDistanceKm) {
      bestDistanceKm = distKm;
      bestMatch = {
        slug: city.slug.trim().toLowerCase(),
        name: city.name,
        nameZh: city.nameZh,
        distanceKm: distKm,
      };
    }
  }

  return bestMatch;
}

function adaptEventToProxyLocation(
  ev: EventForecast,
  targetLat: number,
  targetLon: number,
  utcOffsetSeconds: number,
): EventForecast {
  const oldGeo = ev.geometry;
  const newGeo = computeSolarEvent(
    targetLat,
    targetLon,
    oldGeo.dateISO,
    oldGeo.dayIndex,
    oldGeo.kind,
    utcOffsetSeconds,
  );

  const adaptedColumns = ev.columns.map((col) => {
    const pt = destinationPoint(
      targetLat,
      targetLon,
      newGeo.azimuthDeg,
      col.distanceKm,
    );
    return {
      ...col,
      lat: Number(pt.lat.toFixed(4)),
      lon: Number(pt.lon.toFixed(4)),
    };
  });

  const crossSection =
    ev.crossSection && ev.crossSection.rhGrid.length > 0
      ? ev.crossSection
      : buildCrossSectionGrid(adaptedColumns, ev.aerosol);

  const adaptedTimeline = ev.timeline.map((pt) => {
    const sampleTs = newGeo.eventTimestampMs + pt.signedOffsetMin * 60_000;
    return {
      ...pt,
      clockLabel: formatLocalTimeHHMM(sampleTs, utcOffsetSeconds),
      solarElevationDeg:
        Math.round(
          computeSolarPosition(targetLat, targetLon, sampleTs).elevationDeg *
            100,
        ) / 100,
    };
  });

  const adaptedPeakPoint =
    adaptedTimeline.find((pt) => pt.twilightMin === ev.peakPoint.twilightMin) ??
    {
      ...ev.peakPoint,
      clockLabel: formatLocalTimeHHMM(
        newGeo.eventTimestampMs + ev.peakPoint.signedOffsetMin * 60_000,
        utcOffsetSeconds,
      ),
    };

  let adaptedShootBrief: ShootBrief;
  if (adaptedTimeline.length > 0 && ev.clouds && ev.aerosol) {
    const rebuilt = buildShootBrief(
      newGeo,
      ev.vividnessIndex,
      ev.tier,
      adaptedTimeline,
      adaptedPeakPoint,
      ev.clouds,
      ev.aerosol,
    );
    adaptedShootBrief = {
      ...ev.shootBrief,
      ...rebuilt,
      bearingDeg: Math.round(newGeo.azimuthDeg),
      compassDir: newGeo.compassDir,
    };
  } else {
    const deltaMin = Math.round(
      (newGeo.eventTimestampMs - oldGeo.eventTimestampMs) / 60_000,
    );
    adaptedShootBrief = {
      ...ev.shootBrief,
      recommendedArrivalClock: shiftClockLabel(
        ev.shootBrief.recommendedArrivalClock,
        deltaMin,
      ),
      peakClock: adaptedPeakPoint.clockLabel,
      windowStartClock: shiftClockLabel(
        ev.shootBrief.windowStartClock,
        deltaMin,
      ),
      windowEndClock: shiftClockLabel(ev.shootBrief.windowEndClock, deltaMin),
      bearingDeg: Math.round(newGeo.azimuthDeg),
      compassDir: newGeo.compassDir,
    };
  }

  return {
    ...ev,
    geometry: newGeo,
    columns: adaptedColumns,
    crossSection,
    timeline: adaptedTimeline,
    peakPoint: adaptedPeakPoint,
    shootBrief: adaptedShootBrief,
  };
}

/**
 * Loads `./data/manifest.json` describing all precomputed city snapshots.
 * Cached in memory for 5 minutes; returns `null` gracefully if snapshots have
 * not yet been generated or cannot be fetched.
 */
export async function fetchSnapshotManifest(
  forceReload = false,
): Promise<SnapshotManifest | null> {
  if (!hasFetchRuntime()) return null;

  const nowMs = Date.now();
  if (
    !forceReload &&
    manifestCache &&
    nowMs - manifestCache.savedAtMs < SNAPSHOT_MEMORY_TTL_MS
  ) {
    return manifestCache.data;
  }

  if (!forceReload && inFlightManifest) {
    return inFlightManifest;
  }

  const task = (async (): Promise<SnapshotManifest | null> => {
    const raw = await fetchJsonSoft<unknown>('./data/manifest.json');
    const data = isValidManifest(raw)
      ? {
          ...raw,
          cities: raw.cities.filter((city) =>
            getPreloadedCityBySlug(city.slug),
          ),
        }
      : null;
    manifestCache = { savedAtMs: Date.now(), data };
    return data;
  })();

  inFlightManifest = task;
  try {
    return await task;
  } finally {
    if (inFlightManifest === task) {
      inFlightManifest = null;
    }
  }
}

/**
 * Loads a single precomputed city snapshot JSON (`./data/cities/<slug>.json`).
 * Cached in memory for 5 minutes and deduplicates concurrent requests.
 */
export async function loadPreloadedCitySnapshot(
  rawSlug: string,
): Promise<PreloadedCitySnapshot | null> {
  if (!hasFetchRuntime()) return null;

  const slug = rawSlug.trim().toLowerCase();
  if (!slug || !SLUG_PATTERN.test(slug)) return null;

  const nowMs = Date.now();
  const cached = citySnapshotCache.get(slug);
  if (cached && nowMs - cached.savedAtMs < SNAPSHOT_MEMORY_TTL_MS) {
    return cached.data;
  }

  const existing = inFlightCitySnapshots.get(slug);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<PreloadedCitySnapshot | null> => {
    const raw = await fetchJsonSoft<unknown>(
      `./data/cities/${encodeURIComponent(slug)}.json`,
    );
    const data = isValidCitySnapshot(raw) ? raw : null;
    citySnapshotCache.set(slug, { savedAtMs: Date.now(), data });
    return data;
  })();

  inFlightCitySnapshots.set(slug, task);
  try {
    return await task;
  } finally {
    if (inFlightCitySnapshots.get(slug) === task) {
      inFlightCitySnapshots.delete(slug);
    }
  }
}

/**
 * Attempts to satisfy a forecast request instantaneously from precomputed static
 * JSON snapshots (`./data/cities/<slug>.json`) with zero live Open-Meteo API calls.
 *
 * Resolution priority:
 *  1. Explicit `location.slug`
 *  2. Nearest city in `manifest.cities` within 18 km
 *  3. Nearest city in `PRELOADED_CITIES` within 18 km
 *
 * Returns `null` if no matching snapshot exists or if the snapshot is stale.
 */
export async function tryLoadPreloadedForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
): Promise<FullForecastBundle | null> {
  if (!isBrowserRuntime()) return null;

  let candidateSlug = location.slug?.trim().toLowerCase() || null;

  if (!candidateSlug) {
    const manifest = await fetchSnapshotManifest();
    if (manifest && manifest.cities.length > 0) {
      const nearestManifest = findNearestManifestCity(
        manifest.cities,
        location.lat,
        location.lon,
        NEAREST_CITY_RADIUS_KM,
      );
      if (nearestManifest) {
        candidateSlug = nearestManifest.city.slug.trim().toLowerCase();
      }
    }

    if (!candidateSlug) {
      const nearestCatalog = findNearestPreloadedCity(
        location.lat,
        location.lon,
        NEAREST_CITY_RADIUS_KM,
      );
      if (nearestCatalog?.slug) {
        candidateSlug = nearestCatalog.slug.trim().toLowerCase();
      }
    }
  }

  if (!candidateSlug) return null;

  // If manifest was recently checked and confirmed absent, avoid redundant 404 requests.
  if (
    manifestCache &&
    manifestCache.data === null &&
    Date.now() - manifestCache.savedAtMs < SNAPSHOT_MEMORY_TTL_MS
  ) {
    return null;
  }

  const snap = await loadPreloadedCitySnapshot(candidateSlug);
  if (!snap) return null;

  const nowMs = Date.now();
  if (!isSnapshotFresh(snap, nowMs)) {
    return null;
  }

  const hydrateEvents = (list: EventForecast[]): EventForecast[] =>
    list.map((ev) =>
      ev.crossSection && ev.crossSection.rhGrid.length > 0
        ? ev
        : {
            ...ev,
            crossSection: buildCrossSectionGrid(ev.columns, ev.aerosol),
          },
    );

  const gfsHydrated = hydrateEvents(snap.gfsEvents);
  const hasEcmwf =
    Array.isArray(snap.ecmwfEvents) && snap.ecmwfEvents.length > 0;
  const ecmwfHydrated =
    hasEcmwf && snap.ecmwfEvents ? hydrateEvents(snap.ecmwfEvents) : undefined;

  const events =
    activeModel === 'gfs'
      ? gfsHydrated
      : ecmwfHydrated ?? gfsHydrated;
  const alternateModelEvents =
    activeModel === 'gfs'
      ? ecmwfHydrated
      : ecmwfHydrated
        ? gfsHydrated
        : undefined;

  const nextScheduledUpdateMs =
    typeof snap.nextScheduledUpdateMs === 'number' &&
    Number.isFinite(snap.nextScheduledUpdateMs) &&
    snap.nextScheduledUpdateMs > nowMs
      ? snap.nextScheduledUpdateMs
      : getNextRefreshTimestampMs(nowMs);

  return {
    location: {
      ...snap.location,
      ...location,
      slug: snap.slug,
      timezone: snap.timezone,
      elevationM: location.elevationM ?? snap.location.elevationM,
      isPreloaded: true,
    },
    generatedAtMs: snap.generatedAtMs,
    timezone: snap.timezone,
    utcOffsetSeconds: snap.utcOffsetSeconds,
    activeModel,
    events,
    alternateModelEvents,
    source: 'snapshot',
    snapshotSlotId: snap.slotId,
    snapshotSlug: snap.slug,
    nextScheduledUpdateMs,
  };
}

/**
 * Loads the nearest preloaded city's snapshot within `maxRadiusKm` (default 120 km)
 * as a regional atmospheric proxy when live Open-Meteo fetching is rate-limited,
 * offline, or unavailable. Rehydrates cross-sections and recomputes exact local
 * solar event timestamps, azimuths, timeline clock labels, and shoot briefs for
 * the user's exact coordinates.
 */
export async function tryLoadRegionalProxyForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  maxRadiusKm = DEFAULT_PROXY_RADIUS_KM,
): Promise<FullForecastBundle | null> {
  if (
    !hasFetchRuntime() ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lon) ||
    maxRadiusKm <= 0
  ) {
    return null;
  }

  const targetLat = clamp(location.lat, -89.9, 89.9);
  const targetLon = normalizeLongitude(location.lon);

  let nearest: NearestStationMatch | null = null;
  const manifest = await fetchSnapshotManifest();
  if (manifest && manifest.cities.length > 0) {
    const manifestMatch = findNearestManifestCity(
      manifest.cities,
      targetLat,
      targetLon,
      maxRadiusKm,
    );
    if (manifestMatch) {
      const slug = manifestMatch.city.slug.trim().toLowerCase();
      const catalogFallback = getPreloadedCityBySlug(slug);
      nearest = {
        slug,
        name: manifestMatch.city.name || catalogFallback?.name || slug,
        nameZh: manifestMatch.city.nameZh ?? catalogFallback?.nameZh,
        distanceKm: manifestMatch.distanceKm,
      };
    }
  } else {
    nearest = findNearestCatalogStation(targetLat, targetLon, maxRadiusKm);
  }

  if (!nearest) return null;

  const snap = await loadPreloadedCitySnapshot(nearest.slug);
  if (!snap) return null;

  const nowMs = Date.now();
  if (!isSnapshotFresh(snap, nowMs)) {
    return null;
  }

  const locationTzOffset = location.timezone
    ? computeIanaUtcOffsetSeconds(location.timezone, nowMs)
    : null;
  const effectiveTimezone = location.timezone || snap.timezone;
  const effectiveUtcOffset =
    locationTzOffset !== null ? locationTzOffset : snap.utcOffsetSeconds;

  const adaptEvents = (list: EventForecast[]): EventForecast[] =>
    list.map((ev) =>
      adaptEventToProxyLocation(ev, targetLat, targetLon, effectiveUtcOffset),
    );

  const gfsAdapted = adaptEvents(snap.gfsEvents);
  const hasEcmwf =
    Array.isArray(snap.ecmwfEvents) && snap.ecmwfEvents.length > 0;
  const ecmwfAdapted =
    hasEcmwf && snap.ecmwfEvents ? adaptEvents(snap.ecmwfEvents) : undefined;

  const events =
    activeModel === 'gfs' ? gfsAdapted : ecmwfAdapted ?? gfsAdapted;
  const alternateModelEvents =
    activeModel === 'gfs'
      ? ecmwfAdapted
      : ecmwfAdapted
        ? gfsAdapted
        : undefined;

  const nextScheduledUpdateMs =
    typeof snap.nextScheduledUpdateMs === 'number' &&
    Number.isFinite(snap.nextScheduledUpdateMs) &&
    snap.nextScheduledUpdateMs > nowMs
      ? snap.nextScheduledUpdateMs
      : getNextRefreshTimestampMs(nowMs);

  const proxyReference: ProxyReferenceInfo = {
    slug: snap.slug,
    cityName: nearest.name || snap.location.name,
    cityNameZh: nearest.nameZh ?? snap.location.nameZh,
    distanceKm: Math.max(1, Math.round(nearest.distanceKm)),
  };

  return {
    location: {
      ...location,
      lat: location.lat,
      lon: location.lon,
      timezone: effectiveTimezone,
      elevationM: location.elevationM ?? snap.location.elevationM,
      isPreloaded: false,
    },
    generatedAtMs: snap.generatedAtMs,
    timezone: effectiveTimezone,
    utcOffsetSeconds: effectiveUtcOffset,
    activeModel,
    events,
    alternateModelEvents,
    source: 'regional_proxy',
    proxyReference,
    snapshotSlotId: snap.slotId,
    snapshotSlug: snap.slug,
    nextScheduledUpdateMs,
  };
}

/**
 * Computes exact sunrise and sunset `SolarEventGeometry` objects for Today,
 * Tomorrow, and Day+2 (6 events) at any global coordinate with zero network calls.
 * Derives UTC offset from `location.timezone` via `Intl.DateTimeFormat` when
 * available, falling back to `Math.round(lon / 15) * 3600`.
 */
export function buildAstronomicalFallbackGeometries(
  location: LocationPoint,
  nowMs = Date.now(),
): SolarEventGeometry[] {
  const lat = clamp(location.lat, -89.9, 89.9);
  const lon = normalizeLongitude(location.lon);

  const ianaOffset = location.timezone
    ? computeIanaUtcOffsetSeconds(location.timezone, nowMs)
    : null;
  const lonEstOffset = Math.round(lon / 15) * 3600;
  const utcOffsetSeconds =
    ianaOffset !== null ? ianaOffset : lonEstOffset === 0 ? 0 : lonEstOffset;

  const todayISO = getTodayDateISOInTimezone(
    nowMs,
    ianaOffset !== null && location.timezone ? location.timezone : '',
    utcOffsetSeconds,
  );

  const dayIndices: readonly (0 | 1 | 2)[] = [0, 1, 2];
  const kinds: readonly EventKind[] = ['sunrise', 'sunset'];
  const geometries: SolarEventGeometry[] = [];

  for (const dayIndex of dayIndices) {
    const dateISO = addDaysToDateISO(todayISO, dayIndex);
    for (const kind of kinds) {
      geometries.push(
        computeSolarEvent(lat, lon, dateISO, dayIndex, kind, utcOffsetSeconds),
      );
    }
  }

  return geometries;
}

/**
 * Clears in-memory snapshot manifest and per-city JSON caches.
 */
export function clearSnapshotMemoryCache(): void {
  manifestCache = null;
  inFlightManifest = null;
  citySnapshotCache.clear();
  inFlightCitySnapshots.clear();
}
