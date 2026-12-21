import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  LocationPoint,
  PreloadedCitySnapshot,
  SnapshotManifest,
  SnapshotManifestCity,
} from '../src/engine/types.ts';
import { PRELOADED_CITIES } from '../src/services/japanCities.ts';
import {
  getActiveRefreshSlot,
  getActiveSlotStartMs,
  getNextRefreshTimestampMs,
  REFRESH_SCHEDULE_JST_STRINGS,
} from '../src/services/refreshSchedule.ts';

const MANIFEST_URL = process.env.MANIFEST_URL ??
  'https://realzuoc.github.io/sunset-glow-forecast/data/manifest.json';
const MAX_SNAPSHOT_AGE_MS = 24 * 60 * 60 * 1000;
export const SNAPSHOT_VERSION = 2;

export async function readPublishedJson(file: string): Promise<unknown> {
  const url = new URL(file, MANIFEST_URL);
  url.searchParams.set('t', String(Date.now()));
  const response = await fetch(url, {
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url.pathname}`);
  return response.json();
}

type SnapshotTime = Pick<SnapshotManifestCity, 'slotId' | 'generatedAtMs'>;

export function inActiveSlot(entry: SnapshotTime, nowMs: number): boolean {
  return entry.slotId === getActiveRefreshSlot(nowMs).id &&
    Number.isFinite(entry.generatedAtMs) &&
    entry.generatedAtMs >= getActiveSlotStartMs(nowMs) &&
    entry.generatedAtMs <= nowMs;
}

// A successful partial update can leave individual cities in an older window.
// Check the actual dates as well as slot ids, which repeat every day.
export function hasFreshCoverage(value: unknown, nowMs: number): boolean {
  const manifest = value as SnapshotManifest | null;
  if (manifest?.version !== SNAPSHOT_VERSION || !inActiveSlot(manifest, nowMs) ||
      !Array.isArray(manifest.cities) || manifest.cities.length !== PRELOADED_CITIES.length) {
    return false;
  }
  return PRELOADED_CITIES.every((city) =>
    manifest.cities.some((entry) =>
      entry?.slug === city.slug && entry.lat === city.lat && entry.lon === city.lon &&
      inActiveSlot(entry, nowMs),
    ),
  );
}

// The selected Japanese and Chinese locations have fixed year-round offsets.
function localDate(ms: number, offsetSeconds: number, day = 0): string {
  return new Date(ms + offsetSeconds * 1000 + day * 86_400_000).toISOString().slice(0, 10);
}

/** Accept legacy three-day snapshots only as fallbacks during the transition. */
export function isUsableSnapshot(
  value: unknown,
  city: LocationPoint,
  nowMs: number,
): value is PreloadedCitySnapshot {
  const snap = value as PreloadedCitySnapshot | null;
  if (!snap || ![1, SNAPSHOT_VERSION].includes(snap.version) ||
      snap.slug !== city.slug || snap.location?.lat !== city.lat || snap.location.lon !== city.lon ||
      !Number.isFinite(snap.generatedAtMs) || snap.generatedAtMs > nowMs ||
      nowMs - snap.generatedAtMs >= MAX_SNAPSHOT_AGE_MS ||
      snap.slotId !== getActiveRefreshSlot(snap.generatedAtMs).id ||
      !snap.timezone || !Number.isFinite(snap.utcOffsetSeconds) ||
      Math.abs(snap.utcOffsetSeconds) > 14 * 3600) {
    return false;
  }

  const eventCount = snap.version === 1 ? 6 : 8;
  return [snap.gfsEvents, snap.ecmwfEvents].every((events, model) =>
    Array.isArray(events) && events.length === eventCount &&
    events.every((event, i) => {
      const day = Math.floor(i / 2);
      return event?.model === (model === 0 ? 'gfs' : 'ecmwf') &&
        event.geometry?.kind === (i % 2 === 0 ? 'sunrise' : 'sunset') &&
        event.geometry.dateISO === localDate(snap.generatedAtMs, snap.utcOffsetSeconds, day) &&
        Number.isFinite(event.vividnessIndex) && event.columns?.length > 0 &&
        event.timeline?.length > 0;
    }),
  );
}

/** Always use catalog slugs for filenames, never paths supplied by the manifest. */
export async function loadSnapshots(
  dataDir: string,
  fromPages: boolean,
): Promise<Map<string, PreloadedCitySnapshot>> {
  const snapshots = new Map<string, PreloadedCitySnapshot>();
  await Promise.all(PRELOADED_CITIES.map(async (city) => {
    const slug = city.slug!;
    const file = `cities/${slug}.json`;
    try {
      const value: unknown = fromPages
        ? await readPublishedJson(file)
        : JSON.parse(await readFile(path.join(dataDir, file), 'utf8'));
      if (!isUsableSnapshot(value, city, Date.now())) throw new Error('stale or incomplete data');
      snapshots.set(slug, value);
    } catch (error) {
      if (fromPages) console.warn(`[restore] Cannot reuse ${slug}: ${String(error)}`);
    }
  }));
  return snapshots;
}

export function createManifest(
  snapshots: ReadonlyMap<string, PreloadedCitySnapshot>,
  nowMs: number,
  requireAll: boolean,
): SnapshotManifest {
  const cities: SnapshotManifestCity[] = [];
  const missing: string[] = [];
  let version = SNAPSHOT_VERSION;
  for (const city of PRELOADED_CITIES) {
    const slug = city.slug!;
    const snap = snapshots.get(slug);
    if (!isUsableSnapshot(snap, city, nowMs)) {
      missing.push(slug);
      continue;
    }
    version = Math.min(version, snap.version);
    // A retained snapshot might have been made before local midnight.
    const sunsetScore = (day: number) => snap.gfsEvents.find((event) =>
      event.geometry.kind === 'sunset' &&
      event.geometry.dateISO === localDate(nowMs, snap.utcOffsetSeconds, day),
    )?.vividnessIndex;
    cities.push({
      slug,
      name: city.name,
      nameZh: city.nameZh,
      nameJa: city.nameJa,
      region: city.region,
      country: city.country,
      lat: city.lat,
      lon: city.lon,
      elevationM: snap.location.elevationM ?? city.elevationM,
      timezone: snap.timezone,
      generatedAtMs: snap.generatedAtMs,
      slotId: snap.slotId,
      todaySunsetVividness: sunsetScore(0),
      tomorrowSunsetVividness: sunsetScore(1),
    });
  }
  if (!cities.length || (requireAll && missing.length)) {
    throw new Error(`Refusing to publish without usable data for ${missing.join(', ')}`);
  }

  // The latest window covered by *all* cities starts with the oldest file.
  // A run that crosses a slot boundary must not hide the remaining stale cities.
  const generatedAtMs = Math.min(...cities.map((city) => city.generatedAtMs));
  return {
    version,
    generatedAtMs,
    slotId: getActiveRefreshSlot(generatedAtMs).id,
    nextScheduledUpdateMs: getNextRefreshTimestampMs(nowMs),
    scheduleJst: REFRESH_SCHEDULE_JST_STRINGS,
    cities,
  };
}
