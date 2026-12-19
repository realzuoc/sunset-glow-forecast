import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RAY_SAMPLE_DISTANCES_KM,
  STANDARD_PRESSURE_ALTITUDE_KM,
} from '../../engine/types.ts';
import type {
  LocationPoint,
  PreloadedCitySnapshot,
  SnapshotManifest,
} from '../../engine/types.ts';
import {
  computeSolarEvent,
  destinationPoint,
  formatLocalTimeHHMM,
} from '../../engine/astronomy.ts';
import {
  LITE_RAY_DISTANCES_KM,
  MICRO_RAY_DISTANCES_KM,
  clearForecastCache,
  fetchFullForecast,
  searchLocations,
} from '../weatherApi.ts';
import {
  buildAstronomicalFallbackGeometries,
  clearSnapshotMemoryCache,
  tryLoadRegionalProxyForecast,
} from '../snapshotService.ts';

function buildMockHourlyResponse(
  timesSec: number[],
  model: 'gfs' | 'ecmwf' | 'cams',
  cloudCoverOverride?: number,
): Record<string, number[]> {
  const n = timesSec.length;
  const fill = (val: number): number[] => Array.from({ length: n }, () => val);

  if (model === 'cams') {
    return {
      time: timesSec,
      aerosol_optical_depth: fill(0.16),
      dust: fill(8),
      pm2_5: fill(14),
    };
  }

  const midCloud = cloudCoverOverride ?? 35;
  const base: Record<string, number[]> = {
    time: timesSec,
    temperature_2m: fill(20),
    relative_humidity_2m: fill(60),
    cloud_cover: fill(cloudCoverOverride ?? 45),
    cloud_cover_low: fill(10),
    cloud_cover_mid: fill(midCloud),
    cloud_cover_high: fill(40),
    precipitation: fill(0),
    cape: fill(50),
    wind_speed_10m: fill(4),
    wind_direction_10m: fill(270),
  };

  if (model === 'gfs') {
    base.boundary_layer_height = fill(1200);
  }

  const pressureLevels = [1000, 925, 850, 700, 500, 400, 300, 200] as const;
  for (const p of pressureLevels) {
    base[`relative_humidity_${p}hPa`] = fill(p === 500 ? 82 : 45);
    base[`temperature_${p}hPa`] = fill(
      20 - 6.5 * STANDARD_PRESSURE_ALTITUDE_KM[p],
    );
    if (model === 'gfs') {
      base[`cloud_cover_${p}hPa`] = fill(p === 500 ? (cloudCoverOverride ?? 55) : 10);
    }
  }

  // Only the 4 steering levels are returned by the slimmed Open-Meteo query
  base.wind_speed_850hPa = fill(10);
  base.wind_direction_850hPa = fill(270);
  base.wind_speed_700hPa = fill(16);
  base.wind_direction_700hPa = fill(270);
  base.wind_speed_500hPa = fill(24);
  base.wind_direction_500hPa = fill(270);
  base.wind_speed_300hPa = fill(36);
  base.wind_direction_300hPa = fill(270);

  return base;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function getNodeEnv(): Record<string, string | undefined> {
  const g = globalThis as {
    process?: { env?: Record<string, string | undefined> };
  };
  if (!g.process) g.process = { env: {} };
  if (!g.process.env) g.process.env = {};
  return g.process.env;
}

describe('weatherApi slim Open-Meteo queries & OPEN_METEO_API_KEY routing', () => {
  const originalFetch = globalThis.fetch;
  let originalApiKey: string | undefined;

  beforeEach(() => {
    clearForecastCache();
    clearSnapshotMemoryCache();
    const env = getNodeEnv();
    originalApiKey = env.OPEN_METEO_API_KEY;
    delete env.OPEN_METEO_API_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    const env = getNodeEnv();
    if (originalApiKey === undefined) {
      delete env.OPEN_METEO_API_KEY;
    } else {
      env.OPEN_METEO_API_KEY = originalApiKey;
    }
    vi.restoreAllMocks();
  });

  it('requests slim GFS, ECMWF, and CAMS variables and cleanly interpolates wind & derived fields', async () => {
    const requestedUrls: string[] = [];
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url);
      const latCount = (parsed.searchParams.get('latitude') ?? '').split(',').length;
      const model: 'gfs' | 'ecmwf' | 'cams' = url.includes('/ecmwf')
        ? 'ecmwf'
        : url.includes('/air-quality')
          ? 'cams'
          : 'gfs';

      const hourly = buildMockHourlyResponse(timesSec, model);
      const payload = Array.from({ length: latCount }, () => ({
        latitude: 35.68,
        longitude: 139.65,
        elevation: 40,
        utc_offset_seconds: 32400,
        timezone: 'Asia/Tokyo',
        hourly,
      }));

      return new Response(JSON.stringify(latCount === 1 ? payload[0] : payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const bundle = await fetchFullForecast(
      {
        name: 'Tokyo',
        lat: 35.6762,
        lon: 139.6503,
        elevationM: 40,
        timezone: 'Asia/Tokyo',
      },
      'gfs',
      true,
      { forceLive: true },
    );

    expect(requestedUrls).toHaveLength(3);

    const gfsUrl = new URL(requestedUrls.find((u) => u.includes('/v1/gfs'))!);
    const ecmwfUrl = new URL(requestedUrls.find((u) => u.includes('/v1/ecmwf'))!);
    const camsUrl = new URL(requestedUrls.find((u) => u.includes('/air-quality'))!);

    const gfsVars = (gfsUrl.searchParams.get('hourly') ?? '').split(',');
    const ecmwfVars = (ecmwfUrl.searchParams.get('hourly') ?? '').split(',');
    const camsVars = (camsUrl.searchParams.get('hourly') ?? '').split(',');

    // Slimmed variables are excluded
    expect(gfsVars).not.toContain('dew_point_2m');
    expect(gfsVars).not.toContain('visibility');
    expect(gfsVars.some((v) => v.startsWith('geopotential_height_'))).toBe(false);
    expect(gfsVars).not.toContain('wind_speed_1000hPa');
    expect(gfsVars).not.toContain('wind_speed_925hPa');
    expect(gfsVars).not.toContain('wind_speed_400hPa');
    expect(gfsVars).not.toContain('wind_speed_200hPa');

    // Core 4 steering levels are requested
    for (const p of [850, 700, 500, 300]) {
      expect(gfsVars).toContain(`wind_speed_${p}hPa`);
      expect(gfsVars).toContain(`wind_direction_${p}hPa`);
      expect(ecmwfVars).toContain(`wind_speed_${p}hPa`);
      expect(ecmwfVars).toContain(`wind_direction_${p}hPa`);
    }

    expect(ecmwfVars).not.toContain('dew_point_2m');
    expect(ecmwfVars.some((v) => v.startsWith('geopotential_height_'))).toBe(false);
    expect(ecmwfVars).not.toContain('wind_speed_400hPa');

    expect(camsVars).toEqual(['aerosol_optical_depth', 'dust', 'pm2_5']);

    // Check computed column physics & interpolated non-steering winds
    expect(bundle.events[0].columns).toHaveLength(RAY_SAMPLE_DISTANCES_KM.length);
    const col0 = bundle.events[0].columns.find((c) => c.distanceKm === 0);
    expect(col0).toBeDefined();
    expect(col0!.visibilityM).toBe(20_000);
    expect(col0!.pm10UgM3).toBeCloseTo(14 * 1.5, 4);
    expect(col0!.dewPoint2m).toBeCloseTo(12.0, 0);

    const lvl925 = col0!.levels.find((l) => l.pressureHpa === 925)!;
    const lvl400 = col0!.levels.find((l) => l.pressureHpa === 400)!;
    const lvl200 = col0!.levels.find((l) => l.pressureHpa === 200)!;

    expect(lvl925.altitudeKm).toBe(STANDARD_PRESSURE_ALTITUDE_KM[925]);
    expect(lvl400.altitudeKm).toBe(STANDARD_PRESSURE_ALTITUDE_KM[400]);
    expect(lvl200.altitudeKm).toBe(STANDARD_PRESSURE_ALTITUDE_KM[200]);

    // 925 hPa (0.76 km) sits midway between 10m (4 m/s) and 850 hPa (10 m/s)
    expect(lvl925.windSpeedMs).toBeGreaterThan(6.5);
    expect(lvl925.windSpeedMs).toBeLessThan(7.8);
    expect(lvl925.windDirDeg).toBeCloseTo(270, 1);

    // 400 hPa (7.19 km) sits between 500 hPa (24 m/s) and 300 hPa (36 m/s)
    expect(lvl400.windSpeedMs).toBeGreaterThan(28.5);
    expect(lvl400.windSpeedMs).toBeLessThan(30.5);
    expect(lvl400.windDirDeg).toBeCloseTo(270, 1);

    // 200 hPa clamps to top steering level 300 hPa (36 m/s)
    expect(lvl200.windSpeedMs).toBeCloseTo(36, 1);
    expect(lvl200.windDirDeg).toBeCloseTo(270, 1);
  });

  it('routes to customer Open-Meteo endpoints with apikey when OPEN_METEO_API_KEY is set', async () => {
    getNodeEnv().OPEN_METEO_API_KEY = 'test-secret-key-123';
    const requestedUrls: string[] = [];
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url);
      const latCount = (parsed.searchParams.get('latitude') ?? '').split(',').length;
      const model: 'gfs' | 'ecmwf' | 'cams' = url.includes('/ecmwf')
        ? 'ecmwf'
        : url.includes('/air-quality')
          ? 'cams'
          : 'gfs';

      const hourly = buildMockHourlyResponse(timesSec, model);
      const payload = Array.from({ length: latCount }, () => ({
        latitude: 35.68,
        longitude: 139.65,
        elevation: 40,
        utc_offset_seconds: 32400,
        timezone: 'Asia/Tokyo',
        hourly,
      }));

      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await fetchFullForecast(
      {
        name: 'Tokyo',
        lat: 35.6762,
        lon: 139.6503,
        elevationM: 40,
        timezone: 'Asia/Tokyo',
      },
      'gfs',
      true,
      { forceLive: true },
    );

    expect(requestedUrls).toHaveLength(3);
    const gfsUrl = new URL(requestedUrls.find((u) => u.includes('/v1/gfs'))!);
    const ecmwfUrl = new URL(requestedUrls.find((u) => u.includes('/v1/ecmwf'))!);
    const camsUrl = new URL(requestedUrls.find((u) => u.includes('/air-quality'))!);

    expect(gfsUrl.hostname).toBe('customer-api.open-meteo.com');
    expect(ecmwfUrl.hostname).toBe('customer-api.open-meteo.com');
    expect(camsUrl.hostname).toBe('customer-air-quality-api.open-meteo.com');
    expect(gfsUrl.searchParams.get('apikey')).toBe('test-secret-key-123');
    expect(ecmwfUrl.searchParams.get('apikey')).toBe('test-secret-key-123');
    expect(camsUrl.searchParams.get('apikey')).toBe('test-secret-key-123');
  });
});

describe('resilient custom-city forecasting, degradation, caching, geocoding & proxy fallbacks', () => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    clearForecastCache();
    clearSnapshotMemoryCache();
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('fetches lightweight single-model forecast with 13 unique coords and interpolates to 16 columns', async () => {
    expect(LITE_RAY_DISTANCES_KM).toEqual([-100, 0, 100, 200, 325, 475, 650]);

    const requestedUrls: string[] = [];
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url);
      const lats = (parsed.searchParams.get('latitude') ?? '').split(',');
      const lons = (parsed.searchParams.get('longitude') ?? '').split(',');
      const model: 'gfs' | 'ecmwf' | 'cams' = url.includes('/ecmwf')
        ? 'ecmwf'
        : url.includes('/air-quality')
          ? 'cams'
          : 'gfs';

      // Vary cloud cover by coordinate index so interpolation between sampled points can be verified.
      const payload = lats.map((latStr, idx) => ({
        latitude: Number(latStr),
        longitude: Number(lons[idx]),
        elevation: 35,
        utc_offset_seconds: 3600,
        timezone: 'Europe/Paris',
        hourly: buildMockHourlyResponse(timesSec, model, 20 + idx * 5),
      }));

      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const bundle = await fetchFullForecast(
      {
        name: 'Paris',
        lat: 48.8566,
        lon: 2.3522,
        timezone: 'Europe/Paris',
      },
      'gfs',
      true, // Even when true, lightweight forces single-model fetch
      { forceLive: true, lightweight: true },
    );

    // Only GFS + CAMS (no ECMWF alternate model call)
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls.some((u) => u.includes('/v1/gfs'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/air-quality'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/v1/ecmwf'))).toBe(false);

    // 7 sunrise + 6 sunset (shared origin) = 13 unique coordinates
    const gfsUrl = new URL(requestedUrls.find((u) => u.includes('/v1/gfs'))!);
    const camsUrl = new URL(requestedUrls.find((u) => u.includes('/air-quality'))!);
    expect((gfsUrl.searchParams.get('latitude') ?? '').split(',')).toHaveLength(13);
    expect((camsUrl.searchParams.get('latitude') ?? '').split(',')).toHaveLength(13);

    expect(bundle.source).toBe('live_lite');
    expect(bundle.isLightweightLive).toBe(true);
    expect(bundle.alternateModelEvents).toBeUndefined();
    expect(bundle.events).toHaveLength(6);

    for (const ev of bundle.events) {
      expect(ev.columns).toHaveLength(16);
      expect(ev.columns.map((c) => c.distanceKm)).toEqual([
        ...RAY_SAMPLE_DISTANCES_KM,
      ]);
      expect(ev.crossSection.distancesKm).toEqual([...RAY_SAMPLE_DISTANCES_KM]);

      // Verify exact great-circle coordinates at interpolated distances (e.g. 50 km)
      const col50 = ev.columns.find((c) => c.distanceKm === 50)!;
      const expectedPt = destinationPoint(
        48.8566,
        2.3522,
        ev.geometry.azimuthDeg,
        50,
      );
      expect(col50.lat).toBeCloseTo(expectedPt.lat, 3);
      expect(col50.lon).toBeCloseTo(expectedPt.lon, 3);
    }

    // For sunrise event: index 1 = 0 km (cloud 25%), index 2 = 100 km (cloud 30%) -> 50 km interpolates to 27.5%
    const sunrise0 = bundle.events.find((e) => e.geometry.kind === 'sunrise')!;
    const sr0 = sunrise0.columns.find((c) => c.distanceKm === 0)!;
    const sr50 = sunrise0.columns.find((c) => c.distanceKm === 50)!;
    const sr100 = sunrise0.columns.find((c) => c.distanceKm === 100)!;
    expect(sr50.cloudTotal).toBeCloseTo((sr0.cloudTotal + sr100.cloudTotal) / 2, 4);
  });

  it('automatically degrades to 5-coord micro-ray batch on HTTP 429 and falls back CAMS cleanly', async () => {
    expect(MICRO_RAY_DISTANCES_KM).toEqual([0, 200, 400]);

    const gfsCoordCounts: number[] = [];
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const parsed = new URL(url);
      const latCount = (parsed.searchParams.get('latitude') ?? '').split(',').length;

      if (url.includes('/air-quality')) {
        // CAMS also hits 429 -> should degrade gracefully to default AOD without crashing
        return new Response(JSON.stringify({ reason: 'Rate limit exceeded' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/v1/gfs')) {
        gfsCoordCounts.push(latCount);
        if (gfsCoordCounts.length === 1) {
          return new Response(
            JSON.stringify({ reason: 'Minutely API request limit exceeded' }),
            {
              status: 429,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        const payload = Array.from({ length: latCount }, (_, idx) => ({
          latitude: 47.37,
          longitude: 8.54,
          elevation: 408,
          utc_offset_seconds: 3600,
          timezone: 'Europe/Zurich',
          hourly: buildMockHourlyResponse(timesSec, 'gfs', 30 + idx * 10),
        }));
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const bundle = await fetchFullForecast(
      {
        name: 'Zurich',
        lat: 47.3769,
        lon: 8.5417,
        timezone: 'Europe/Zurich',
      },
      'gfs',
      false,
      { forceLive: true, lightweight: true },
    );

    // First attempt used 13 coords (lite), hit 429 -> retried ONCE with 5 unique micro-ray coords
    expect(gfsCoordCounts).toEqual([13, 5]);
    expect(bundle.events).toHaveLength(6);

    for (const ev of bundle.events) {
      expect(ev.columns).toHaveLength(16);
      expect(ev.columns.map((c) => c.distanceKm)).toEqual([
        ...RAY_SAMPLE_DISTANCES_KM,
      ]);
      // Edge clamping: -100 km and -50 km match 0 km; 450..650 km match 400 km
      const colNeg100 = ev.columns.find((c) => c.distanceKm === -100)!;
      const col0 = ev.columns.find((c) => c.distanceKm === 0)!;
      const col400 = ev.columns.find((c) => c.distanceKm === 400)!;
      const col650 = ev.columns.find((c) => c.distanceKm === 650)!;
      expect(colNeg100.cloudTotal).toBeCloseTo(col0.cloudTotal, 4);
      expect(col650.cloudTotal).toBeCloseTo(col400.cloudTotal, 4);
      // CAMS 429 gracefully fell back to clean default AOD 0.18
      expect(col0.aod550).toBeCloseTo(0.18, 4);
    }
  });

  it('handles slot-aligned cache hit, lightweight-to-full upgrade, opposite-model swap, and live hooks', async () => {
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);
    let fetchCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      fetchCount++;
      const url = String(input);
      const parsed = new URL(url);
      const latCount = (parsed.searchParams.get('latitude') ?? '').split(',').length;
      const model: 'gfs' | 'ecmwf' | 'cams' = url.includes('/ecmwf')
        ? 'ecmwf'
        : url.includes('/air-quality')
          ? 'cams'
          : 'gfs';

      const hourly = buildMockHourlyResponse(timesSec, model);
      const payload = Array.from({ length: latCount }, () => ({
        latitude: 39.9,
        longitude: 116.4,
        elevation: 43,
        utc_offset_seconds: 28800,
        timezone: 'Asia/Shanghai',
        hourly,
      }));
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const loc: LocationPoint = {
      name: 'Beijing',
      lat: 39.9042,
      lon: 116.4074,
      timezone: 'Asia/Shanghai',
    };

    const beforeLiveFetch = vi.fn();
    const onLiveFetchComplete = vi.fn();

    // 1. Lightweight live fetch -> 2 network requests (GFS + CAMS)
    const liteBundle = await fetchFullForecast(loc, 'gfs', false, {
      lightweight: true,
      beforeLiveFetch,
      onLiveFetchComplete,
    });
    expect(liteBundle.source).toBe('live_lite');
    expect(liteBundle.isLightweightLive).toBe(true);
    expect(fetchCount).toBe(2);
    expect(beforeLiveFetch).toHaveBeenCalledTimes(1);
    expect(onLiveFetchComplete).toHaveBeenCalledTimes(1);

    // 2. Repeat lightweight request -> served from slot-aligned cache with 0 network calls
    const cachedLite = await fetchFullForecast(loc, 'gfs', false, {
      lightweight: true,
      beforeLiveFetch,
      onLiveFetchComplete,
    });
    expect(cachedLite.source).toBe('cached_live');
    expect(fetchCount).toBe(2);
    expect(beforeLiveFetch).toHaveBeenCalledTimes(1);

    // 3. Request full dual-model (upgrade from lite cache) -> triggers live fetch (GFS + ECMWF + CAMS)
    const fullBundle = await fetchFullForecast(loc, 'gfs', true, {
      beforeLiveFetch,
      onLiveFetchComplete,
    });
    expect(fullBundle.source).toBe('live');
    expect(fullBundle.alternateModelEvents).toHaveLength(6);
    expect(fetchCount).toBe(5); // +3 requests
    expect(beforeLiveFetch).toHaveBeenCalledTimes(2);
    expect(onLiveFetchComplete).toHaveBeenCalledTimes(2);

    // 4. Remove ECMWF-keyed entries from localStorage & memory cache indirectly by only leaving GFS in localStorage
    const gfsStorageKeys: string[] = [];
    const ecmwfStorageKeys: string[] = [];
    for (let i = 0; i < globalThis.localStorage.length; i++) {
      const k = globalThis.localStorage.key(i);
      if (!k) continue;
      if (k.endsWith(',ecmwf')) ecmwfStorageKeys.push(k);
      if (k.endsWith(',gfs')) gfsStorageKeys.push(k);
    }
    expect(gfsStorageKeys.length).toBeGreaterThan(0);
    const savedGfsRaw = globalThis.localStorage.getItem(gfsStorageKeys[0])!;
    clearForecastCache();
    globalThis.localStorage.setItem(gfsStorageKeys[0], savedGfsRaw);

    // Switching to ECMWF swaps the cached GFS dual-model bundle with 0 network calls!
    const swappedEcmwf = await fetchFullForecast(loc, 'ecmwf', true, {
      beforeLiveFetch,
      onLiveFetchComplete,
    });
    expect(swappedEcmwf.source).toBe('cached_live');
    expect(swappedEcmwf.activeModel).toBe('ecmwf');
    expect(swappedEcmwf.events[0].model).toBe('ecmwf');
    expect(swappedEcmwf.alternateModelEvents?.[0].model).toBe('gfs');
    expect(fetchCount).toBe(5); // Zero extra network calls
    expect(beforeLiveFetch).toHaveBeenCalledTimes(2);
    expect(ecmwfStorageKeys.length).toBeGreaterThan(0);
  });

  it('falls back to OpenStreetMap Nominatim when Open-Meteo Geocoding fails or returns 0 results', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('geocoding-api.open-meteo.com')) {
        return new Response(JSON.stringify({ reason: 'Too many requests' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('nominatim.openstreetmap.org')) {
        return new Response(
          JSON.stringify([
            {
              lat: '35.7347',
              lon: '140.8269',
              name: 'Choshi',
              display_name: 'Choshi, Chiba, Japan',
              address: {
                city: 'Choshi',
                state: 'Chiba',
                country: 'Japan',
                country_code: 'jp',
              },
            },
          ]),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const results = await searchLocations('Choshi', 'en');
    expect(calledUrls.some((u) => u.includes('geocoding-api.open-meteo.com'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('nominatim.openstreetmap.org/search'))).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      name: 'Choshi',
      admin: 'Chiba',
      country: 'Japan',
      lat: 35.7347,
      lon: 140.8269,
      isPreloaded: false,
    });
  });

  it('tryLoadRegionalProxyForecast loads nearby preloaded snapshot within 120 km and adapts local solar geometry', async () => {
    // First generate a realistic Tokyo snapshot using mocked Open-Meteo
    const nowSec = Math.floor(Date.now() / 3600_000) * 3600;
    const timesSec = Array.from({ length: 72 }, (_, i) => nowSec + (i - 12) * 3600);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const parsed = new URL(url);
      const latCount = (parsed.searchParams.get('latitude') ?? '').split(',').length;
      const model: 'gfs' | 'ecmwf' | 'cams' = url.includes('/ecmwf')
        ? 'ecmwf'
        : url.includes('/air-quality')
          ? 'cams'
          : 'gfs';

      const hourly = buildMockHourlyResponse(timesSec, model);
      const payload = Array.from({ length: latCount }, () => ({
        latitude: 35.68,
        longitude: 139.65,
        elevation: 40,
        utc_offset_seconds: 32400,
        timezone: 'Asia/Tokyo',
        hourly,
      }));
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const tokyoLoc: LocationPoint = {
      slug: 'tokyo',
      name: 'Tokyo',
      nameZh: '东京',
      lat: 35.6762,
      lon: 139.6503,
      elevationM: 40,
      timezone: 'Asia/Tokyo',
      isPreloaded: true,
    };

    const tokyoBundle = await fetchFullForecast(tokyoLoc, 'gfs', true, {
      forceLive: true,
    });

    // Build a realistic static PreloadedCitySnapshot (with compacted crossSections)
    const tokyoSnapshot: PreloadedCitySnapshot = {
      version: 1,
      slug: 'tokyo',
      location: tokyoLoc,
      generatedAtMs: Date.now(),
      slotId: 'afternoon',
      nextScheduledUpdateMs: Date.now() + 3_600_000,
      timezone: 'Asia/Tokyo',
      utcOffsetSeconds: 32400,
      gfsEvents: tokyoBundle.events.map((ev) => ({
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
      })),
      ecmwfEvents: tokyoBundle.alternateModelEvents?.map((ev) => ({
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
      })),
    };

    const manifest: SnapshotManifest = {
      version: 1,
      generatedAtMs: Date.now(),
      slotId: 'afternoon',
      nextScheduledUpdateMs: Date.now() + 3_600_000,
      scheduleJst: ['00:00 JST', '04:30 JST', '09:00 JST', '13:30 JST', '15:30 JST'],
      cities: [
        {
          slug: 'tokyo',
          name: 'Tokyo',
          nameZh: '东京',
          lat: 35.6762,
          lon: 139.6503,
          elevationM: 40,
          timezone: 'Asia/Tokyo',
          generatedAtMs: Date.now(),
          slotId: 'afternoon',
        },
      ],
    };

    clearSnapshotMemoryCache();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json') || url === './data/manifest.json') {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/tokyo.json') || url === './data/cities/tokyo.json') {
        return new Response(JSON.stringify(tokyoSnapshot), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    // Choshi is ~106 km east of Tokyo -> sunset happens ~4.7 minutes earlier than Tokyo
    const choshi: LocationPoint = {
      name: 'Choshi',
      nameZh: '铫子',
      lat: 35.7347,
      lon: 140.8269,
    };

    const proxyBundle = await tryLoadRegionalProxyForecast(choshi, 'gfs', 120);
    expect(proxyBundle).not.toBeNull();
    expect(proxyBundle!.source).toBe('regional_proxy');
    expect(proxyBundle!.location.name).toBe('Choshi');
    expect(proxyBundle!.location.lat).toBe(35.7347);
    expect(proxyBundle!.location.lon).toBe(140.8269);
    expect(proxyBundle!.location.isPreloaded).toBe(false);
    expect(proxyBundle!.proxyReference).toEqual({
      slug: 'tokyo',
      cityName: 'Tokyo',
      cityNameZh: '东京',
      distanceKm: 106,
    });
    expect(proxyBundle!.events).toHaveLength(6);
    expect(proxyBundle!.alternateModelEvents).toHaveLength(6);

    const origSunset = tokyoBundle.events.find((e) => e.id === 'day0_sunset')!;
    const adaptedSunset = proxyBundle!.events.find((e) => e.id === 'day0_sunset')!;
    const expectedChoshiGeo = computeSolarEvent(
      choshi.lat,
      choshi.lon,
      origSunset.geometry.dateISO,
      origSunset.geometry.dayIndex,
      'sunset',
      32400,
    );

    // Cross-section rehydrated cleanly
    expect(adaptedSunset.crossSection.rhGrid.length).toBeGreaterThan(0);

    // Exact local solar geometry recomputed for Choshi (approx 4.7 min earlier than Tokyo)
    expect(adaptedSunset.geometry.eventTimestampMs).toBe(
      expectedChoshiGeo.eventTimestampMs,
    );
    expect(
      origSunset.geometry.eventTimestampMs -
        adaptedSunset.geometry.eventTimestampMs,
    ).toBeGreaterThan(4 * 60_000);
    expect(adaptedSunset.geometry.localTimeStr).toBe(
      expectedChoshiGeo.localTimeStr,
    );
    expect(adaptedSunset.geometry.azimuthDeg).toBeCloseTo(
      expectedChoshiGeo.azimuthDeg,
      4,
    );

    // Timeline clock labels, peakPoint, and shootBrief adapted to Choshi
    const samplePt = adaptedSunset.timeline.find((p) => p.twilightMin === 10)!;
    expect(samplePt.clockLabel).toBe(
      formatLocalTimeHHMM(
        expectedChoshiGeo.eventTimestampMs + samplePt.signedOffsetMin * 60_000,
        32400,
      ),
    );
    expect(adaptedSunset.peakPoint.clockLabel).toBe(
      adaptedSunset.timeline.find(
        (p) => p.twilightMin === adaptedSunset.peakPoint.twilightMin,
      )!.clockLabel,
    );
    expect(adaptedSunset.shootBrief.peakClock).toBe(
      adaptedSunset.peakPoint.clockLabel,
    );
    expect(adaptedSunset.shootBrief.bearingDeg).toBe(
      Math.round(expectedChoshiGeo.azimuthDeg),
    );
    expect(adaptedSunset.shootBrief.compassDir).toBe(
      expectedChoshiGeo.compassDir,
    );

    // Alternate model events are also adapted to Choshi
    const altSunset = proxyBundle!.alternateModelEvents!.find(
      (e) => e.id === 'day0_sunset',
    )!;
    expect(altSunset.geometry.eventTimestampMs).toBe(
      expectedChoshiGeo.eventTimestampMs,
    );

    // Locations >120 km away from all manifest stations return null
    const farAway = await tryLoadRegionalProxyForecast(
      { name: 'Sydney', lat: -33.8688, lon: 151.2093 },
      'gfs',
      120,
    );
    expect(farAway).toBeNull();
  });

  it('buildAstronomicalFallbackGeometries returns 6 valid SolarEventGeometry items for any global lat/lon', () => {
    const locations: LocationPoint[] = [
      { name: 'Paris', lat: 48.8566, lon: 2.3522, timezone: 'Europe/Paris' },
      { name: 'Sydney', lat: -33.8688, lon: 151.2093 },
      { name: 'New York', lat: 40.7128, lon: -74.006 },
      { name: 'London', lat: 51.5074, lon: -0.1278 },
    ];

    const hhmmPattern = /^\d{2}:\d{2}$/;
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;

    for (const loc of locations) {
      const geos = buildAstronomicalFallbackGeometries(loc);
      expect(geos).toHaveLength(6);

      const expectedOrder = [
        [0, 'sunrise'],
        [0, 'sunset'],
        [1, 'sunrise'],
        [1, 'sunset'],
        [2, 'sunrise'],
        [2, 'sunset'],
      ] as const;

      geos.forEach((geo, idx) => {
        expect(geo.dayIndex).toBe(expectedOrder[idx][0]);
        expect(geo.kind).toBe(expectedOrder[idx][1]);
        expect(geo.dateISO).toMatch(datePattern);
        expect(Number.isFinite(geo.eventTimestampMs)).toBe(true);
        expect(geo.localTimeStr).toMatch(hhmmPattern);
        expect(geo.goldenHourStartStr).toMatch(hhmmPattern);
        expect(geo.goldenHourEndStr).toMatch(hhmmPattern);
        expect(geo.blueHourStartStr).toMatch(hhmmPattern);
        expect(geo.blueHourEndStr).toMatch(hhmmPattern);
        expect(geo.azimuthDeg).toBeGreaterThanOrEqual(0);
        expect(geo.azimuthDeg).toBeLessThan(360);
        expect(geo.compassDir.length).toBeGreaterThan(0);
        expect(geo.linearSpeedKmMin).toBeGreaterThan(0);

        if (geo.kind === 'sunrise') {
          expect(geo.azimuthDeg).toBeLessThan(180);
        } else {
          expect(geo.azimuthDeg).toBeGreaterThan(180);
        }
      });

      // Strictly increasing timestamps across Today -> Tomorrow -> Day+2
      for (let i = 1; i < geos.length; i++) {
        expect(geos[i].eventTimestampMs).toBeGreaterThan(
          geos[i - 1].eventTimestampMs,
        );
      }
    }
  });
});
