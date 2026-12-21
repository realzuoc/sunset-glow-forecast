import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeSolarEvent } from '../../engine/astronomy.ts';

const city = {
  name: 'Suzhou',
  lat: 31.2989,
  lon: 120.5853,
  timezone: 'Asia/Shanghai',
};

const weather = vi.fn(async (input: RequestInfo | URL) => {
  const latitudes = new URL(String(input)).searchParams.get('latitude')!.split(',');
  return Response.json(latitudes.map(() => ({
    timezone: city.timezone,
    utc_offset_seconds: 28_800,
    hourly: { time: [Date.now() / 1000], temperature_2m: [17], cloud_cover: [37] },
  })));
});

describe('browser forecast cache', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('fetch', weather.mockClear());
    // 00:30 JST and still the previous calendar day in China.
    vi.setSystemTime(new Date('2026-12-20T15:30:00Z'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reuses one dual-model record across tabs, including local midnight and a GPS lookup', async () => {
    const firstTab = await import('../weatherApi.ts');
    const live = await firstTab.fetchFullForecast(city, 'gfs');
    expect(live.events[0].geometry.dateISO).toBe('2026-12-20');
    expect(weather).toHaveBeenCalledTimes(3);

    // Start another module instance with only the same persistent IndexedDB.
    vi.resetModules();
    vi.setSystemTime(new Date('2026-12-20T19:29:59.999Z'));
    const secondTab = await import('../weatherApi.ts');
    const target = { name: 'Current Location', lat: city.lat, lon: city.lon + 0.07 };
    const beforeLiveFetch = vi.fn();
    const hit = await secondTab.fetchFullForecast(target, 'ecmwf', true, { beforeLiveFetch });

    expect(beforeLiveFetch).not.toHaveBeenCalled();
    expect(weather).toHaveBeenCalledTimes(3);
    expect(hit.source).toBe('cached_live');
    expect(hit.location).toMatchObject(target);
    expect(hit.generatedAtMs).toBe(live.generatedAtMs);
    expect(hit.events).toHaveLength(6);
    expect(hit.events[0].model).toBe('ecmwf');
    expect(hit.alternateModelEvents?.[0].model).toBe('gfs');
    expect(hit.events[0].geometry).toEqual(
      computeSolarEvent(target.lat, target.lon, '2026-12-21', 0, 'sunrise', 28_800),
    );
    expect(hit.events[5].geometry.dateISO).toBe('2026-12-23');
    expect(hit.events[0].crossSection.rhGrid.length).toBeGreaterThan(0);

    const cache = await import('../forecastCache.ts');
    await cache.writeForecastCache(hit);
    // 7 km from the last hit but 13 km from the original station.
    const far = { ...target, lon: city.lon + 0.14 };
    expect(await cache.readForecastCache(far, 'gfs', false)).toBeNull();

    vi.setSystemTime(new Date('2026-12-20T19:30:00Z'));
    await cache.writeForecastCache(live); // A late response cannot revive the old slot.
    expect(await cache.readForecastCache(city, 'gfs', false)).toBeNull();
  });

  it('selects the nearest compatible source, including similar names and different models', async () => {
    const { fetchFullForecast } = await import('../weatherApi.ts');
    const { readForecastCache, clearLocalForecastCache } = await import('../forecastCache.ts');
    const first = await fetchFullForecast(city, 'gfs', false, { lightweight: true });
    expect(await readForecastCache(city, 'ecmwf', false)).toBeNull();
    expect(await readForecastCache(city, 'gfs', true)).toBeNull();

    vi.setSystemTime(first.generatedAtMs + 1000);
    const other = { ...city, lon: city.lon + 0.15 };
    const second = await fetchFullForecast(other, 'gfs', true);
    const target = { ...city, name: '苏州', lon: city.lon + 0.06 };
    expect((await readForecastCache(target, 'gfs', false))?.generatedAtMs).toBe(first.generatedAtMs);
    expect((await readForecastCache(target, 'gfs', true))?.generatedAtMs).toBe(second.generatedAtMs);
    expect((await readForecastCache(target, 'ecmwf', false))?.location.name).toBe(target.name);
    expect(await readForecastCache({ ...city, lat: city.lat + 2 }, 'gfs', false)).toBeNull();

    await clearLocalForecastCache();
    expect(await readForecastCache(target, 'gfs', false)).toBeNull();
  });

  it('expires at each of the five JST boundaries, independent of the date or age of the request', async () => {
    const { fetchFullForecast } = await import('../weatherApi.ts');
    const { writeForecastCache, readForecastCache } = await import('../forecastCache.ts');
    vi.setSystemTime(new Date('2026-12-20T04:00:00+09:00'));
    const bundle = await fetchFullForecast(city, 'gfs', false);
    // All timestamps below still fall on the 20th by the station's clock.
    for (const time of ['04:30', '09:00', '13:30', '15:30', '00:00']) {
      const date = time === '00:00' ? '2026-12-21' : '2026-12-20';
      const boundary = Date.parse(`${date}T${time}:00+09:00`);
      vi.setSystemTime(boundary - 60_000);
      await writeForecastCache({ ...bundle, generatedAtMs: Date.now() });
      vi.setSystemTime(boundary - 1);
      const hit = await readForecastCache(city, 'gfs', false);
      expect(hit?.nextScheduledUpdateMs).toBe(boundary);
      vi.setSystemTime(boundary);
      expect(await readForecastCache(city, 'gfs', false)).toBeNull();
    }
  });

  it('uses the active tab when both persistent stores are blocked', async () => {
    const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
    vi.stubGlobal('indexedDB', { open: denied });
    vi.stubGlobal('localStorage', { setItem: denied, get length() { return denied(); } });
    const { fetchFullForecast } = await import('../weatherApi.ts');
    const live = await fetchFullForecast(city, 'gfs', false, { lightweight: true });
    const cached = await fetchFullForecast(city, 'gfs', false, { lightweight: true });
    expect(cached.source).toBe('cached_live');
    expect(cached.generatedAtMs).toBe(live.generatedAtMs);
    expect(weather).toHaveBeenCalledTimes(2);
  });

  it('keeps existing forecasts when the localStorage fallback fills and uses memory for new ones', async () => {
    const data = new Map<string, string>([['other-app:preference', 'dark']]);
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('localStorage', {
      get length() { return data.size; },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      getItem: (key: string) => data.get(key) ?? null,
      setItem(key: string, value: string) {
        if (data.size >= 2) throw new DOMException('Full', 'QuotaExceededError');
        data.set(key, value);
      },
      removeItem: (key: string) => data.delete(key),
    });
    const { fetchFullForecast } = await import('../weatherApi.ts');
    const { readForecastCache, clearLocalForecastCache } = await import('../forecastCache.ts');
    const other = { ...city, lat: city.lat + 1 };
    await fetchFullForecast(city, 'gfs', false);
    await fetchFullForecast(other, 'gfs', false);
    expect((await readForecastCache(city, 'gfs', false))?.source).toBe('cached_live');
    expect((await readForecastCache(other, 'gfs', false))?.source).toBe('cached_live');
    expect(data.size).toBe(2);
    await clearLocalForecastCache();
    expect(data).toEqual(new Map([['other-app:preference', 'dark']]));
    expect(await readForecastCache(other, 'gfs', false)).toBeNull();
  });
});
