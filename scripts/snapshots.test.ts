import { readFileSync } from 'node:fs';
import { appendFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EventForecast,
  LocationPoint,
  PreloadedCitySnapshot,
  SnapshotManifest,
  WeatherModel,
} from '../src/engine/types.ts';
import { PRELOADED_CITIES } from '../src/services/japanCities.ts';
import { getActiveRefreshSlot, REFRESH_SLOTS_JST } from '../src/services/refreshSchedule.ts';
import { BatchRateLimitError } from '../src/services/weatherApi.ts';
import { generateSnapshots } from './generate-snapshots.ts';
import { createManifest, hasFreshCoverage, isUsableSnapshot } from './snapshot-state.ts';

vi.mock('node:fs/promises', () => ({
  appendFile: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(), rename: vi.fn(), writeFile: vi.fn(),
}));

const midnight = Date.parse('2026-01-01T00:00:00+09:00');
const now = midnight + 1_000;

function fixture(city: LocationPoint, generatedAtMs: number, version = 2): PreloadedCitySnapshot {
  const utcOffsetSeconds = (city.timezone === 'Asia/Tokyo' ? 9 : 8) * 3600;
  const events = (model: WeatherModel) =>
    Array.from({ length: version === 2 ? 8 : 6 }, (_, i) => {
      const day = Math.floor(i / 2);
      const local = new Date(generatedAtMs + utcOffsetSeconds * 1_000 + day * 86_400_000);
      return {
        model,
        geometry: { kind: i % 2 ? 'sunset' : 'sunrise', dateISO: local.toISOString().slice(0, 10) },
        vividnessIndex: day,
        columns: [{}],
        timeline: [{}],
      } as EventForecast;
    });
  return {
    version, generatedAtMs, utcOffsetSeconds,
    location: city, slug: city.slug!, timezone: city.timezone!,
    slotId: getActiveRefreshSlot(generatedAtMs).id,
    nextScheduledUpdateMs: midnight,
    gfsEvents: events('gfs'), ecmwfEvents: events('ecmwf'),
  };
}

function published(timestamp = now) {
  return new Map(PRELOADED_CITIES.map((city) => [city.slug!, fixture(city, timestamp)]));
}

function setupPages(event: string, files = published()) {
  vi.useFakeTimers({ now });
  vi.stubEnv('GITHUB_EVENT_NAME', event);
  vi.stubEnv('GITHUB_OUTPUT', 'output');
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    const slug = url.pathname.split('/').pop()!.split('.')[0];
    return files.has(slug) ? Response.json(files.get(slug)) : new Response(null, { status: 404 });
  }));
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
}

function stagedManifest(): SnapshotManifest {
  const calls = vi.mocked(writeFile).mock.calls;
  expect(calls).toHaveLength(PRELOADED_CITIES.length + 1);
  expect(calls.at(-1)![0]).toMatch(/manifest\.json\.tmp$/);
  return JSON.parse(String(calls.at(-1)![1]));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('refresh windows and published coverage', () => {
  it('targets all five JST boundaries in the UTC workflow', () => {
    const yaml = readFileSync(new URL('../.github/workflows/update-forecasts.yml', import.meta.url), 'utf8');
    const times = [...yaml.matchAll(/cron: '(0|30) ([\d,]+) \* \* \*'/g)]
      .flatMap(([, minute, hours]) => hours.split(',').map((hour) => ((Number(hour) + 9) % 24) * 60 + Number(minute)))
      .sort((a, b) => a - b);
    expect(times).toEqual(REFRESH_SLOTS_JST.map((slot) => slot.jstHour * 60 + slot.jstMinute));
  });

  it('requires one current timestamp for every catalog city, including on the next day', () => {
    const manifest = createManifest(published(), now, true);
    expect(hasFreshCoverage(manifest, now)).toBe(true);
    expect(hasFreshCoverage(manifest, now + 86_400_000)).toBe(false);
    expect(hasFreshCoverage({ ...manifest, version: 1 }, now)).toBe(false);
    expect(hasFreshCoverage({ ...manifest, cities: manifest.cities.slice(1) }, now)).toBe(false);
    manifest.cities[0].generatedAtMs = now + 1;
    expect(hasFreshCoverage(manifest, now)).toBe(false);
    manifest.cities[0].generatedAtMs = midnight - 1;
    expect(hasFreshCoverage(manifest, now)).toBe(false);
    manifest.cities[0] = manifest.cities[1];
    expect(hasFreshCoverage(manifest, now)).toBe(false);
  });

  it('keeps a batch crossing midnight eligible for retry and indexes scores by local date', () => {
    const files = published();
    for (const slug of ['tokyo', 'shanghai']) {
      files.set(slug, fixture(files.get(slug)!.location, midnight - 1));
    }
    const manifest = createManifest(files, now, true);
    expect(hasFreshCoverage(manifest, now)).toBe(false);
    expect(manifest.slotId).toBe('before_sunset');
    expect(manifest.cities.find((city) => city.slug === 'tokyo')).toMatchObject({
      generatedAtMs: midnight - 1, todaySunsetVividness: 1, tomorrowSunsetVividness: 2,
    });
    expect(manifest.cities.find((city) => city.slug === 'shanghai')).toMatchObject({
      todaySunsetVividness: 0, tomorrowSunsetVividness: 1,
    });
  });

  it('accepts recent legacy fallback files but rejects mismatched, expired and broken ones', () => {
    const city = PRELOADED_CITIES[0];
    const legacy = fixture(city, now, 1);
    expect(isUsableSnapshot(legacy, city, now)).toBe(true);
    expect(isUsableSnapshot(legacy, city, now + 86_400_000)).toBe(false);
    expect(isUsableSnapshot(legacy, PRELOADED_CITIES[1], now)).toBe(false);
    expect(isUsableSnapshot({ ...legacy, version: 2 }, city, now)).toBe(false);
    expect(isUsableSnapshot({ ...legacy, ecmwfEvents: [] }, city, now)).toBe(false);
    legacy.gfsEvents[0].geometry.dateISO = '2000-01-01';
    expect(isUsableSnapshot(legacy, city, now)).toBe(false);
  });
});

describe('Pages publishing', () => {
  it.each(['push', 'schedule'])('restores a complete manifest on %s with no redundant weather calls', async (event) => {
    setupPages(event);
    const generate = vi.fn();
    await generateSnapshots(['--publish', '--only-stale'], 'data', generate);
    expect(generate).not.toHaveBeenCalled();
    expect(hasFreshCoverage(stagedManifest(), now)).toBe(true);
    expect(appendFile).toHaveBeenCalledWith('output', 'publish=true\n');
  });

  it('preserves untouched cities during a targeted manual refresh', async () => {
    setupPages('workflow_dispatch', published(midnight - 1));
    const generate = vi.fn(async (city: LocationPoint) => fixture(city, now));
    await generateSnapshots(['--publish', '--cities=tokyo'], 'data', generate);
    expect(generate).toHaveBeenCalledTimes(1);
    const { cities } = stagedManifest();
    expect(cities[0]).toMatchObject({ slug: 'tokyo', generatedAtMs: now });
    expect(cities.slice(1).every((city) => city.generatedAtMs === midnight - 1)).toBe(true);
  });

  it('aborts the batch on a long 429 without new requests or a redundant deployment', async () => {
    setupPages('schedule', published(midnight - 1));
    const generate = vi.fn().mockRejectedValue(new BatchRateLimitError(16_922_000));
    await generateSnapshots(['--publish', '--only-stale'], 'data', generate);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(appendFile).toHaveBeenCalledWith('output', 'publish=false\n');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('retries only missing, old or legacy files on a scheduled check', async () => {
    const files = published();
    files.delete('tokyo');
    files.set('shanghai', fixture(files.get('shanghai')!.location, midnight - 1));
    files.set('beijing', fixture(files.get('beijing')!.location, now, 1));
    setupPages('schedule', files);
    const generate = vi.fn(async (city: LocationPoint) => fixture(city, now));
    await generateSnapshots(['--publish', '--only-stale', '--delay-ms=0'], 'data', generate);
    expect(generate.mock.calls.map(([city]) => city.slug)).toEqual(['tokyo', 'shanghai', 'beijing']);
    expect(hasFreshCoverage(stagedManifest(), now)).toBe(true);
  });

  it('recovers a transient city fetch failure on the retry pass', async () => {
    setupPages('schedule', published(midnight - 1));
    let yokohamaAttempts = 0;
    const generate = vi.fn(async (city: LocationPoint) => {
      if (city.slug === 'yokohama' && yokohamaAttempts++ === 0) {
        throw new TypeError('fetch failed');
      }
      return fixture(city, now);
    });
    await generateSnapshots(['--publish', '--only-stale', '--delay-ms=0'], 'data', generate);
    expect(yokohamaAttempts).toBe(2);
    expect(generate).toHaveBeenCalledTimes(PRELOADED_CITIES.length + 1);
    expect(hasFreshCoverage(stagedManifest(), now)).toBe(true);
    expect(appendFile).toHaveBeenCalledWith('output', 'publish=true\n');
  });

  it('refuses to publish if a missing city cannot be recovered', async () => {
    const files = published();
    files.delete('shenzhen');
    setupPages('workflow_dispatch', files);
    const generate = async (city: LocationPoint) => fixture(city, now);
    await expect(generateSnapshots(['--publish', '--cities=tokyo'], 'data', generate))
      .rejects.toThrow(/shenzhen/);
    expect(writeFile).not.toHaveBeenCalled();
    expect(appendFile).not.toHaveBeenCalled();
  });
});
