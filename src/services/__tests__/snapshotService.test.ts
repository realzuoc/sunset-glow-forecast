import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeSolarEvent } from '../../engine/astronomy.ts';
import { buildEventForecast } from '../../engine/forecast.ts';
import { RAY_SAMPLE_DISTANCES_KM, type EventForecast, type WeatherModel } from '../../engine/types.ts';
import { watchForecastWindow } from '../forecastClock.ts';
import { getPreloadedCityBySlug } from '../japanCities.ts';
import {
  clearSnapshotMemoryCache,
  fetchSnapshotManifest,
  loadPreloadedCitySnapshot,
  prepareForecastEvents,
  tryLoadPreloadedForecast,
} from '../snapshotService.ts';

const midnight = Date.parse('2026-12-31T15:00:00Z');
const tokyo = getPreloadedCityBySlug('tokyo')!;
const dates = ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];

function makeEvents(model: WeatherModel): EventForecast[] {
  const columns = RAY_SAMPLE_DISTANCES_KM.map((distanceKm) => ({
    distanceKm, lat: tokyo.lat, lon: tokyo.lon, elevationM: 20,
    temp2m: 20, rh2m: 60, dewPoint2m: 12,
    cloudTotal: 0, cloudLow: 0, cloudMid: 0, cloudHigh: 0,
    visibilityM: 20_000, precipMm: 0, cape: 0, pblHeightM: 1000,
    windSpeed10m: 5, windDir10m: 90, aod550: 0.12,
    dustUgM3: 3, pm25UgM3: 8, pm10UgM3: 10, levels: [],
  }));
  return ([0, 1, 2, 3] as const).flatMap((i) =>
    (['sunrise', 'sunset'] as const).map((kind) => {
      const geometry = computeSolarEvent(tokyo.lat, tokyo.lon, dates[i], i, kind, 32400);
      const event = buildEventForecast(model, geometry, columns, 32400);
      return { ...event, crossSection: {
        rhGrid: [], distancesKm: [], altitudesKm: [], tempGrid: [],
        cloudGrid: [], extinctionGrid: [], terrainKm: [],
      } };
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 1);
  vi.stubGlobal('window', new EventTarget());
});

afterEach(() => {
  clearSnapshotMemoryCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('local calendar and scheduled refreshes', () => {
  it('rolls over selected dates at each city’s midnight without changing raw data', () => {
    const raw = makeEvents('gfs');
    const visible = (now: number, zone: string) =>
      prepareForecastEvents(raw, tokyo, zone, 32400, false, now);
    const jst = visible(midnight, 'Asia/Tokyo');
    expect(jst.map((e) => e.geometry.dateISO)).toEqual(dates.slice(1).flatMap((d) => [d, d]));
    expect(jst.map((e) => e.id)).toEqual(raw.slice(0, 6).map((e) => e.id));
    expect(jst.map((e) => e.geometry.dayIndex)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(jst[0].crossSection.rhGrid.length).toBeGreaterThan(0);
    expect(raw[2].id).toBe('day1_sunrise');
    expect(raw[2].geometry.dayIndex).toBe(1);
    expect(visible(midnight, 'Asia/Shanghai')[0].geometry.dateISO).toBe(dates[0]);
    expect(visible(midnight + 3_600_000, 'Asia/Shanghai')[0].geometry.dateISO).toBe(dates[1]);
  });

  it('wakes at JST boundaries and local midnight, catching up once after sleep', () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', doc);
    const onChange = vi.fn();
    const stop = watchForecastWindow('Asia/Shanghai', 28800, onChange);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenLastCalledWith(midnight, false);
    vi.advanceTimersByTime(3_600_000);
    expect(onChange).toHaveBeenLastCalledWith(midnight + 3_600_000, true);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(9 * 3_600_000);
    expect(onChange).toHaveBeenCalledTimes(2);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenLastCalledWith(midnight + 10 * 3_600_000, false);
    stop();
    vi.advanceTimersByTime(24 * 3_600_000);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('uses the nearest allowed station, retains GPS coordinates and picks up a late deployment', async () => {
    const point = { name: 'Current Location', slug: 'kyoto', lat: 35.69, lon: 139.72 };
    const previous = {
      version: 2, slug: 'tokyo', generatedAtMs: midnight - 3600_000,
      location: tokyo, timezone: 'Asia/Tokyo', utcOffsetSeconds: 32400,
      slotId: 'before_sunset', gfsEvents: makeEvents('gfs'), ecmwfEvents: makeEvents('ecmwf'),
    };
    let published = previous;
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      requests.push(input);
      const path = input.split('?')[0];
      if (path === './data/manifest.json') {
        return Response.json({
          version: 2, slotId: published.slotId, generatedAtMs: published.generatedAtMs,
          cities: [{ ...tokyo, generatedAtMs: published.generatedAtMs }],
        });
      }
      if (path === './data/cities/tokyo.json') return Response.json(published);
      return new Response(null, { status: 404 });
    });

    expect(await loadPreloadedCitySnapshot('kyoto')).toBeNull();
    expect(await tryLoadPreloadedForecast({ ...point, lat: 50 }, 'gfs')).toBeNull();
    expect(requests).toHaveLength(0);

    const first = await tryLoadPreloadedForecast(point, 'ecmwf');
    expect(first?.location).toMatchObject({ ...point, slug: 'tokyo' });
    expect(first?.events).toHaveLength(6);
    expect(first?.events[0].geometry).toEqual(
      computeSolarEvent(point.lat, point.lon, dates[0], 0, 'sunrise', 32400),
    );
    expect(first?.events[0].columns.find((c) => c.distanceKm === 0)).toMatchObject({ lat: point.lat, lon: point.lon });

    vi.setSystemTime(midnight);
    const delayed = await tryLoadPreloadedForecast(point, 'ecmwf');
    expect(requests.filter((req) => req.includes('manifest.json'))).toHaveLength(2);
    expect(delayed?.events[0].geometry.dateISO).toBe(dates[1]);
    expect(delayed?.alternateModelEvents?.[0].geometry.dateISO).toBe(dates[1]);
    expect(delayed?.events[0].model).toBe('ecmwf');
    expect(delayed?.alternateModelEvents?.[0].model).toBe('gfs');

    vi.setSystemTime(midnight + 120_000);
    published = { ...previous, generatedAtMs: midnight + 60_000, slotId: 'midnight' };
    await fetchSnapshotManifest(true);
    const updated = await tryLoadPreloadedForecast(point, 'ecmwf');
    expect(updated?.generatedAtMs).toBe(published.generatedAtMs);
    expect(requests.at(-1)).toBe(`./data/cities/tokyo.json?v=${published.generatedAtMs}`);
    expect(requests.every((req) => req.startsWith('./data/'))).toBe(true);
  });
});
