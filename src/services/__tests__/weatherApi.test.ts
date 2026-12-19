import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STANDARD_PRESSURE_ALTITUDE_KM } from '../../engine/types.ts';
import { clearForecastCache, fetchFullForecast } from '../weatherApi.ts';

function buildMockHourlyResponse(
  timesSec: number[],
  model: 'gfs' | 'ecmwf' | 'cams',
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

  const base: Record<string, number[]> = {
    time: timesSec,
    temperature_2m: fill(20),
    relative_humidity_2m: fill(60),
    cloud_cover: fill(45),
    cloud_cover_low: fill(10),
    cloud_cover_mid: fill(35),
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
      base[`cloud_cover_${p}hPa`] = fill(p === 500 ? 55 : 10);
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
