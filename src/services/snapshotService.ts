import type {
  EventForecast,
  EventKind,
  FullForecastBundle,
  LocationPoint,
  PreloadedCitySnapshot,
  ShootBrief,
  SnapshotManifest,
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
  getPreloadedCityBySlug,
  haversineDistanceKm,
} from './japanCities.ts';
import { getActiveSlotStartMs, getNextRefreshTimestampMs } from './refreshSchedule.ts';

const SNAPSHOT_MEMORY_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_FETCH_TIMEOUT_MS = 8_000;
const NEAREST_CITY_RADIUS_KM = 18;
const DEFAULT_PROXY_RADIUS_KM = 120;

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
      cache: 'no-cache',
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

export function computeIanaUtcOffsetSeconds(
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

/**
 * Select by each forecast's real local date, even while yesterday's snapshot
 * is still on Pages. Keep the fourth day in storage until it enters the outlook.
 * IDs are relative to the visible window, so both models use the same mapping.
 */
export function prepareForecastEvents(
  events: EventForecast[],
  location: LocationPoint,
  timezone: string,
  utcOffsetSeconds: number,
  adaptCoordinates: boolean,
  nowMs = Date.now(),
): EventForecast[] {
  const today = getTodayDateISOInTimezone(nowMs, timezone, utcOffsetSeconds);
  const visible: EventForecast[] = [];
  for (const dayIndex of [0, 1, 2] as const) {
    const date = addDaysToDateISO(today, dayIndex);
    for (const kind of ['sunrise', 'sunset'] as const) {
      const raw = events.find(
        (ev) => ev?.geometry?.dateISO === date && ev.geometry.kind === kind,
      );
      // Older 3-day snapshots may cover only today and tomorrow at rollover.
      if (!raw) return visible.slice(0, dayIndex * 2);
      const event = raw.geometry.dayIndex === dayIndex ? raw : {
        ...raw,
        geometry: { ...raw.geometry, dayIndex },
        id: `day${dayIndex}_${kind}`,
      };
      if (adaptCoordinates) {
        visible.push(adaptEventToProxyLocation(
          event, location.lat, location.lon, utcOffsetSeconds,
        ));
      } else {
        visible.push(event.crossSection?.rhGrid?.length ? event : {
          ...event,
          crossSection: buildCrossSectionGrid(event.columns, event.aerosol),
        });
      }
    }
  }
  return visible;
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
    ev.crossSection?.rhGrid?.length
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

/** Revalidate at every slot boundary even if the last request was seconds ago. */
export async function fetchSnapshotManifest(
  forceReload = false,
): Promise<SnapshotManifest | null> {
  if (!hasFetchRuntime()) return null;

  const nowMs = Date.now();
  if (
    !forceReload &&
    manifestCache &&
    manifestCache.savedAtMs >= getActiveSlotStartMs(nowMs) &&
    nowMs - manifestCache.savedAtMs < SNAPSHOT_MEMORY_TTL_MS
  ) {
    return manifestCache.data;
  }

  if (inFlightManifest) return inFlightManifest;

  const task = (async (): Promise<SnapshotManifest | null> => {
    const suffix = forceReload ? `?t=${nowMs}` : '';
    const raw = await fetchJsonSoft<unknown>(`./data/manifest.json${suffix}`);
    if (!isValidManifest(raw)) return null;
    return {
      ...raw,
      cities: raw.cities.filter((city) =>
        typeof city?.slug === 'string' && getPreloadedCityBySlug(city.slug),
      ),
    };
  })();

  inFlightManifest = task;
  try {
    const data = await task;
    if (inFlightManifest === task) {
      manifestCache = { savedAtMs: nowMs, data };
    }
    return data;
  } finally {
    if (inFlightManifest === task) inFlightManifest = null;
  }
}

/**
 * A deployment can land several hours after its slot started. Compare the
 * individual city's generation time, even when a prior snapshot is in memory.
 */
export async function loadPreloadedCitySnapshot(
  rawSlug: string,
): Promise<PreloadedCitySnapshot | null> {
  if (!hasFetchRuntime()) return null;

  const slug = rawSlug.trim().toLowerCase();
  if (!getPreloadedCityBySlug(slug)) return null;

  const nowMs = Date.now();
  const expected = manifestCache?.data?.cities.find((c) => c.slug === slug)?.generatedAtMs;
  const cached = citySnapshotCache.get(slug);
  const previous = cached?.data;
  const slotStart = getActiveSlotStartMs(nowMs);
  if (previous && previous.generatedAtMs >= (expected ?? 0) && (
    previous.generatedAtMs >= slotStart ||
    (cached.savedAtMs >= slotStart && nowMs - cached.savedAtMs < SNAPSHOT_MEMORY_TTL_MS)
  )) {
    return previous;
  }

  const existing = inFlightCitySnapshots.get(slug);
  if (existing) return existing;

  const task = (async (): Promise<PreloadedCitySnapshot | null> => {
    const url = `./data/cities/${slug}.json`;
    const versioned = expected && (previous || manifestCache?.data?.version === 2);
    const raw = await fetchJsonSoft<unknown>(
      versioned ? `${url}?v=${expected}` : url,
    );
    if (!isValidCitySnapshot(raw) || raw.slug !== slug) return previous ?? null;
    return previous && previous.generatedAtMs > raw.generatedAtMs ? previous : raw;
  })();

  inFlightCitySnapshots.set(slug, task);
  try {
    const data = await task;
    if (inFlightCitySnapshots.get(slug) === task) {
      citySnapshotCache.set(slug, { savedAtMs: nowMs, data });
    }
    return data;
  } finally {
    if (inFlightCitySnapshots.get(slug) === task) inFlightCitySnapshots.delete(slug);
  }
}

/**
 * Use the selected 15 stations as the allowlist. A saved slug may have been
 * retired, or refer to a different point. Always match by real distance.
 */
async function loadNearestForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  maxRadiusKm: number,
  regionalProxy: boolean,
): Promise<FullForecastBundle | null> {
  if (
    !hasFetchRuntime() ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lon) ||
    maxRadiusKm <= 0
  ) return null;

  const candidates = PRELOADED_CITIES.map((city) => ({
    city,
    distanceKm: haversineDistanceKm(location.lat, location.lon, city.lat, city.lon),
  })).filter(({ distanceKm }) => distanceKm <= maxRadiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm);

  if (!candidates.length) return null;
  await fetchSnapshotManifest();

  for (const { city, distanceKm } of candidates) {
    if (!city.slug) continue;
    const snap = await loadPreloadedCitySnapshot(city.slug);
    if (!snap) continue;
    const nowMs = Date.now();
    const ageMs = nowMs - snap.generatedAtMs;
    if (ageMs > SNAPSHOT_MAX_AGE_MS || ageMs < -15 * 60_000) continue;

    const timezone = location.timezone || snap.timezone;
    const utcOffsetSeconds = computeIanaUtcOffsetSeconds(timezone, nowMs)
      ?? snap.utcOffsetSeconds;
    const adapt = distanceKm > 0 || utcOffsetSeconds !== snap.utcOffsetSeconds;
    const prepare = (events: EventForecast[] | undefined) =>
      prepareForecastEvents(events ?? [], location, timezone, utcOffsetSeconds, adapt, nowMs);
    const events = prepare(activeModel === 'gfs' ? snap.gfsEvents : snap.ecmwfEvents);
    if (!events.length) continue;
    const alternate = prepare(activeModel === 'gfs' ? snap.ecmwfEvents : snap.gfsEvents);

    return {
      location: {
        ...location,
        timezone,
        elevationM: location.elevationM ?? snap.location.elevationM,
        isPreloaded: !regionalProxy,
        slug: regionalProxy ? undefined : city.slug,
      },
      generatedAtMs: snap.generatedAtMs,
      timezone,
      utcOffsetSeconds,
      activeModel,
      events,
      alternateModelEvents: alternate.length ? alternate : undefined,
      source: regionalProxy ? 'regional_proxy' : 'snapshot',
      proxyReference: regionalProxy ? {
        slug: city.slug,
        cityName: city.name,
        cityNameZh: city.nameZh,
        distanceKm: Math.max(1, Math.round(distanceKm)),
      } : undefined,
      snapshotSlotId: snap.slotId,
      snapshotSlug: city.slug,
      nextScheduledUpdateMs: getNextRefreshTimestampMs(nowMs),
    };
  }
  return null;
}

/** Reuse a preloaded forecast within 18 km without any live weather calls. */
export async function tryLoadPreloadedForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
): Promise<FullForecastBundle | null> {
  if (!isBrowserRuntime()) return null;
  return loadNearestForecast(location, activeModel, NEAREST_CITY_RADIUS_KM, false);
}

/** Wider, explicitly labeled atmospheric proxy only when live data is unavailable. */
export async function tryLoadRegionalProxyForecast(
  location: LocationPoint,
  activeModel: WeatherModel,
  maxRadiusKm = DEFAULT_PROXY_RADIUS_KM,
): Promise<FullForecastBundle | null> {
  return loadNearestForecast(location, activeModel, maxRadiusKm, true);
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
