import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeSolarEvent } from '../../engine/astronomy.ts';
import { buildEventForecast } from '../../engine/forecast.ts';
import { RAY_SAMPLE_DISTANCES_KM, type EventForecast, type FullForecastBundle } from '../../engine/types.ts';
import {
  fetchLiveViaSharedServer,
  fetchSharedForecastCache,
  getSharedApiBase,
  ServerPolicyBlockError,
  SharedServerUnavailableError,
} from '../sharedCacheClient.ts';

vi.mock('../../firebase.ts', () => ({
  auth: {
    currentUser: {
      getIdToken: vi.fn(async () => 'owner-id-token'),
    },
  },
}));

const suzhou = {
  name: 'Suzhou',
  lat: 31.2989,
  lon: 120.5853,
  timezone: 'Asia/Shanghai',
};

function makeEvents(model: 'gfs' | 'ecmwf'): EventForecast[] {
  const now = Date.now();
  const baseDate = new Date(now + 28_800_000).toISOString().slice(0, 10);
  const columns = RAY_SAMPLE_DISTANCES_KM.map((distanceKm) => ({
    distanceKm,
    lat: suzhou.lat,
    lon: suzhou.lon,
    elevationM: 10,
    temp2m: 16,
    rh2m: 55,
    dewPoint2m: 7,
    cloudTotal: 25,
    cloudLow: 5,
    cloudMid: 10,
    cloudHigh: 20,
    visibilityM: 20_000,
    precipMm: 0,
    cape: 0,
    pblHeightM: 900,
    windSpeed10m: 4,
    windDir10m: 90,
    aod550: 0.14,
    dustUgM3: 2,
    pm25UgM3: 10,
    pm10UgM3: 15,
    levels: [],
  }));
  const addDay = (iso: string, offset: number) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
  };
  return ([0, 1, 2, 3] as const).flatMap((i) =>
    (['sunrise', 'sunset'] as const).map((kind) =>
      buildEventForecast(
        model,
        computeSolarEvent(suzhou.lat, suzhou.lon, addDay(baseDate, i), i, kind, 28_800),
        columns,
        28_800,
      ),
    ),
  );
}

describe('sharedCacheClient', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T08:00:00Z') });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns null outside browser runtimes so Node tests skip network calls', () => {
    vi.stubGlobal('window', undefined);
    expect(getSharedApiBase()).toBeNull();
  });

  it('fetches and adapts a read-only shared cross-user cache hit for a nearby coordinate', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'rosysky-observatory.run.app' },
    });
    const rawBundle: FullForecastBundle = {
      location: suzhou,
      generatedAtMs: Date.now() - 60_000,
      timezone: suzhou.timezone,
      utcOffsetSeconds: 28_800,
      activeModel: 'gfs',
      events: makeEvents('gfs'),
      alternateModelEvents: makeEvents('ecmwf'),
      source: 'live',
      nextScheduledUpdateMs: Date.now() + 3_600_000,
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ hit: true, bundle: rawBundle }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const nearby = { name: 'Suzhou Industrial Park', lat: 31.31, lon: 120.66 };
    const hit = await fetchSharedForecastCache(nearby, 'ecmwf', true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/cache/forecast?');
    expect(hit).not.toBeNull();
    expect(hit?.source).toBe('cached_live');
    expect(hit?.activeModel).toBe('ecmwf');
    expect(hit?.events).toHaveLength(6);
    expect(hit?.alternateModelEvents).toHaveLength(6);
    expect(hit?.location.name).toBe('Suzhou Industrial Park');
    expect(hit?.events[0].columns.find((c) => c.distanceKm === 0)).toMatchObject({
      lat: nearby.lat,
      lon: nearby.lon,
    });
  });

  it('attaches Bearer token on signed-in requests to GET /api/forecast and adapts solar geometry', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'rosysky-observatory.run.app' },
    });
    const liveBundle: FullForecastBundle = {
      location: suzhou,
      generatedAtMs: Date.now(),
      timezone: suzhou.timezone,
      utcOffsetSeconds: 28_800,
      activeModel: 'gfs',
      events: makeEvents('gfs'),
      source: 'live_lite',
      nextScheduledUpdateMs: Date.now() + 3_600_000,
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ hit: false, bundle: liveBundle }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchLiveViaSharedServer(suzhou, 'gfs', true, false, true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0][1];
    expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer owner-id-token');
    expect(res).not.toBeNull();
    expect(res?.source).toBe('live_lite');
    expect(res?.events).toHaveLength(6);
  });

  it('throws ServerPolicyBlockError on HTTP 403/429 instead of falling back to direct client fetch', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'rosysky-observatory.run.app' },
    });
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: 'Cooldown active',
          reason: 'cooldown',
          retryAfterSec: 15,
          usedLastHour: 3,
          hourlyLimit: 10,
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchLiveViaSharedServer(suzhou, 'gfs', true, false, false),
    ).rejects.toBeInstanceOf(ServerPolicyBlockError);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'Public live queries are paused', reason: 'disabled' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(
      fetchLiveViaSharedServer(suzhou, 'gfs', true, false, false),
    ).rejects.toMatchObject({ status: 403, reason: 'disabled' });
  });

  it('throws SharedServerUnavailableError on HTTP 502 and network errors when backend is configured', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'rosysky-observatory.run.app' },
    });
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Upstream unavailable' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchLiveViaSharedServer(suzhou, 'gfs', true, false, false),
    ).rejects.toBeInstanceOf(SharedServerUnavailableError);

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(
      fetchLiveViaSharedServer(suzhou, 'gfs', true, false, false),
    ).rejects.toMatchObject({ status: 503, name: 'SharedServerUnavailableError' });
  });
});
