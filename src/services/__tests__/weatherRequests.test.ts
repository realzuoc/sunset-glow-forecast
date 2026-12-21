import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPreloadedCityBySlug } from '../japanCities.ts';
import { getSlotEpochKey } from '../refreshSchedule.ts';
import { clearForecastCache, fetchFullForecast, fetchLiveCitySnapshotData } from '../weatherApi.ts';

const tokyo = getPreloadedCityBySlug('tokyo')!;
const start = Date.parse('2026-12-21T23:59:59+09:00');

function limited(wait: string) {
  return new Response(null, { status: 429, headers: { 'Retry-After': wait } });
}

function response(input: RequestInfo | URL): Response {
  const params = new URL(String(input)).searchParams;
  const dates = Array.from({ length: 96 }, (_, i) => start / 1000 + (i - 24) * 3600);
  return Response.json(params.get('latitude')!.split(',').map(() => ({
    timezone: 'Asia/Tokyo', utc_offset_seconds: 32400, elevation: 10,
    hourly: {
      time: dates, temperature_2m: dates.map(() => 17), cloud_cover: dates.map(() => 40),
      aerosol_optical_depth: dates.map(() => 0.15),
    },
  })));
}

describe('upstream weather requests', () => {
  beforeEach(async () => {
    await clearForecastCache();
    vi.useFakeTimers({ now: start });
    vi.stubEnv('OPEN_METEO_API_KEY', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['gfs', 'air-quality', 'ecmwf'])('immediately stops a long 429 on %s', async (endpoint) => {
    const fetch = vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes('/v1/' + endpoint) ? limited('16922') : response(url));
    vi.stubGlobal('fetch', fetch);
    const result = expect(fetchLiveCitySnapshotData(tokyo)).rejects.toMatchObject({
      name: 'BatchRateLimitError', retryAfterMs: 16_922_000,
    });
    await vi.runAllTimersAsync();
    await result;
    expect(fetch).toHaveBeenCalledTimes(['gfs', 'air-quality', 'ecmwf'].indexOf(endpoint) + 1);
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  it('retries a short cooldown once, respects HTTP-date and keeps the original slot stamp', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL) => response(url))
      .mockResolvedValueOnce(limited(new Date(start + 2_000).toUTCString()));
    vi.stubGlobal('fetch', fetch);
    const pending = fetchLiveCitySnapshotData(tokyo);
    await vi.runAllTimersAsync();
    const snap = await pending;
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(Date.now() - start).toBeGreaterThanOrEqual(2_000);
    expect(snap.generatedAtMs).toBe(start);
    expect(snap.slotId).toBe('before_sunset');
    expect(getSlotEpochKey(Date.now())).toBe('2026-12-22:midnight');
    expect(snap.gfsEvents).toHaveLength(8);
    expect(snap.ecmwfEvents).toHaveLength(8);
    expect(snap.gfsEvents[7].geometry.dateISO).toBe('2026-12-24');
    for (const [url] of fetch.mock.calls) {
      const params = new URL(String(url)).searchParams;
      expect(params.get('forecast_days')).toBe('4');
      expect(params.get('latitude')!.split(',')).toHaveLength(13);
    }
  });

  it('stops after a second 429 even if the server gives another short delay', async () => {
    const fetch = vi.fn(async () => limited('5'));
    vi.stubGlobal('fetch', fetch);
    const failure = expect(fetchLiveCitySnapshotData(tokyo)).rejects.toMatchObject({
      name: 'BatchRateLimitError', retryAfterMs: 5_000,
    });
    await vi.runAllTimersAsync();
    await failure;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(Date.now() - start).toBe(5_000);
  });

  it('shares simultaneous nearby requests and charges live quota only once', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL) => response(url));
    vi.stubGlobal('fetch', fetch);
    const opts = { lightweight: true, beforeLiveFetch: vi.fn(), onLiveFetchComplete: vi.fn() };
    const kyoto = { name: 'Kyoto', lat: 35.0116, lon: 135.7681, timezone: 'Asia/Tokyo' };
    const gps = { name: 'GPS', lat: 35.02, lon: 135.79 };
    const [first, second] = await Promise.all([
      fetchFullForecast(kyoto, 'gfs', false, opts),
      fetchFullForecast(gps, 'gfs', false, opts),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(opts.beforeLiveFetch).toHaveBeenCalledOnce();
    expect(opts.onLiveFetchComplete).toHaveBeenCalledOnce();
    expect(first.location.name).toBe('Kyoto');
    expect(second.location).toMatchObject(gps);
    expect(second.events).toHaveLength(6);
    expect(second.events[0].columns.find((c) => c.distanceKm === 0)).toMatchObject({
      lat: gps.lat, lon: gps.lon,
    });
  });
});
