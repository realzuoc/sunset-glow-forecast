import type {
  EventForecast,
  FullForecastBundle,
  LocationPoint,
  PreloadedCitySnapshot,
  SnapshotManifest,
  SnapshotManifestCity,
  WeatherModel,
} from '../engine/types.ts';
import { buildCrossSectionGrid } from '../engine/raytracer.ts';
import {
  findNearestPreloadedCity,
  haversineDistanceKm,
} from './japanCities.ts';
import { getNextRefreshTimestampMs } from './refreshSchedule.ts';

const SNAPSHOT_MEMORY_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_FETCH_TIMEOUT_MS = 8_000;
const NEAREST_CITY_RADIUS_KM = 18;
const SLUG_PATTERN = /^[a-z0-9-]+$/;

interface CacheBox<T> {
  savedAtMs: number;
  data: T;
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

function isBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && typeof fetch === 'function';
}

async function fetchJsonSoft<T>(url: string): Promise<T | null> {
  if (!isBrowserRuntime()) return null;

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

function getTodayDateISOInTimezone(
  nowMs: number,
  timezone: string,
  utcOffsetSeconds: number,
): string {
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

  const shifted = new Date(nowMs + utcOffsetSeconds * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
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
): SnapshotManifestCity | null {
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

  return bestCity;
}

/**
 * Loads `./data/manifest.json` describing all precomputed city snapshots.
 * Cached in memory for 5 minutes; returns `null` gracefully if snapshots have
 * not yet been generated or cannot be fetched.
 */
export async function fetchSnapshotManifest(
  forceReload = false,
): Promise<SnapshotManifest | null> {
  if (!isBrowserRuntime()) return null;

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
    const data = isValidManifest(raw) ? raw : null;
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

async function fetchCitySnapshotBySlug(
  rawSlug: string,
): Promise<PreloadedCitySnapshot | null> {
  if (!isBrowserRuntime()) return null;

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
        candidateSlug = nearestManifest.slug.trim().toLowerCase();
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

  const snap = await fetchCitySnapshotBySlug(candidateSlug);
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
 * Clears in-memory snapshot manifest and per-city JSON caches.
 */
export function clearSnapshotMemoryCache(): void {
  manifestCache = null;
  inFlightManifest = null;
  citySnapshotCache.clear();
  inFlightCitySnapshots.clear();
}
