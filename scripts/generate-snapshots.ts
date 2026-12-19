#!/usr/bin/env node
/**
 * RosySky Scheduled Preloaded Snapshot Generator (Node 22 native TypeScript)
 *
 * Usage:
 *   node scripts/generate-snapshots.ts
 *   node scripts/generate-snapshots.ts --cities=tokyo,osaka,kawaguchiko
 *   node scripts/generate-snapshots.ts --delay-ms=4000
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AerosolProfile,
  AtmosphericColumn,
  CloudAnalysis,
  CrossSectionGrid,
  EventForecast,
  GlowTimelinePoint,
  LocationPoint,
  PreloadedCitySnapshot,
  PressureSample,
  SnapshotManifest,
  SnapshotManifestCity,
} from '../src/engine/types.ts';
import { PRELOADED_CITIES } from '../src/services/japanCities.ts';
import {
  getActiveRefreshSlot,
  getNextRefreshTimestampMs,
  REFRESH_SCHEDULE_JST_STRINGS,
} from '../src/services/refreshSchedule.ts';
import { fetchLiveCitySnapshotData } from '../src/services/weatherApi.ts';

// ~148 weighted Open-Meteo calls per city; 15 s spacing (≤4 cities/min)
// stays under the 600 weighted-calls/min free-tier cap.
const DEFAULT_CITY_DELAY_MS = 15_000;
const RATE_LIMIT_PAUSE_MS = 65_000;
const TRANSIENT_ERROR_PAUSE_MS = 8_000;
const MAX_CITY_RETRIES = 3;

interface CliOptions {
  citiesFilter: string[] | null;
  delayMs: number;
  showHelp: boolean;
}

interface CityRunResult {
  slug: string;
  name: string;
  ok: boolean;
  sizeBytes: number;
  elapsedMs: number;
  todayGfs?: number;
  todayEcmwf?: number;
  tomorrowGfs?: number;
  tomorrowEcmwf?: number;
  error?: string;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let citiesFilter: string[] | null = null;
  let delayMs = DEFAULT_CITY_DELAY_MS;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg.startsWith('--cities=')) {
      const raw = arg.slice('--cities='.length).trim();
      if (raw.length > 0) {
        citiesFilter = raw
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
      }
    } else if (arg === '--cities' && i + 1 < argv.length) {
      const raw = argv[++i].trim();
      if (raw.length > 0) {
        citiesFilter = raw
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
      }
    } else if (arg.startsWith('--delay-ms=')) {
      const parsed = Number.parseInt(arg.slice('--delay-ms='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        delayMs = parsed;
      }
    }
  }

  return { citiesFilter, delayMs, showHelp };
}

function printUsage(): void {
  const slugs = PRELOADED_CITIES.map((c) => c.slug)
    .filter((s): s is string => Boolean(s))
    .join(', ');
  console.log(
    [
      'RosySky Preloaded Forecast Snapshot Generator',
      '',
      'Usage:',
      '  node scripts/generate-snapshots.ts [options]',
      '',
      'Options:',
      '  --cities=<slug1,slug2>   Only generate snapshots for listed slugs',
      `  --delay-ms=<ms>          Pause between cities (default: ${DEFAULT_CITY_DELAY_MS})`,
      '  -h, --help               Show this help message',
      '',
      `Available slugs (${PRELOADED_CITIES.length}):`,
      `  ${slugs}`,
    ].join('\n'),
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  if (decimals <= 0) return Math.round(value);
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function roundNullable(value: number | null, decimals: number): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return roundTo(value, decimals);
}


function compactPressureSample(sample: PressureSample): PressureSample {
  return {
    pressureHpa: sample.pressureHpa,
    altitudeKm: roundTo(sample.altitudeKm, 2),
    tempC: roundTo(sample.tempC, 1),
    dewPointC: roundTo(sample.dewPointC, 1),
    rh: roundTo(sample.rh, 1),
    cloudCover: roundTo(sample.cloudCover, 1),
    windSpeedMs: roundTo(sample.windSpeedMs, 1),
    windDirDeg: roundTo(sample.windDirDeg, 0),
  };
}

function compactColumn(col: AtmosphericColumn): AtmosphericColumn {
  return {
    distanceKm: col.distanceKm,
    lat: roundTo(col.lat, 4),
    lon: roundTo(col.lon, 4),
    elevationM: roundTo(col.elevationM, 0),
    temp2m: roundTo(col.temp2m, 1),
    rh2m: roundTo(col.rh2m, 1),
    dewPoint2m: roundTo(col.dewPoint2m, 1),
    cloudTotal: roundTo(col.cloudTotal, 1),
    cloudLow: roundTo(col.cloudLow, 1),
    cloudMid: roundTo(col.cloudMid, 1),
    cloudHigh: roundTo(col.cloudHigh, 1),
    visibilityM: roundTo(col.visibilityM, 0),
    precipMm: roundTo(col.precipMm, 2),
    cape: roundTo(col.cape, 0),
    pblHeightM: roundTo(col.pblHeightM, 0),
    windSpeed10m: roundTo(col.windSpeed10m, 1),
    windDir10m: roundTo(col.windDir10m, 0),
    aod550: roundTo(col.aod550, 3),
    dustUgM3: roundTo(col.dustUgM3, 1),
    pm25UgM3: roundTo(col.pm25UgM3, 1),
    pm10UgM3: roundTo(col.pm10UgM3, 1),
    levels: col.levels.map(compactPressureSample),
  };
}

function compactCrossSection(_grid: CrossSectionGrid): CrossSectionGrid {
  // Rehydrated deterministically on client load via buildCrossSectionGrid(columns, aerosol) in <0.5ms.
  return {
    distancesKm: [],
    altitudesKm: [],
    rhGrid: [],
    cloudGrid: [],
    tempGrid: [],
    extinctionGrid: [],
    terrainKm: [],
  };
}

function compactTimelinePoint(point: GlowTimelinePoint): GlowTimelinePoint {
  return {
    ...point,
    solarElevationDeg: roundTo(point.solarElevationDeg, 2),
    rawLuminance: roundTo(point.rawLuminance, 1),
    attenuatedLuminance: roundTo(point.attenuatedLuminance, 1),
    transmittance550: roundTo(point.transmittance550, 3),
    illuminatedMinKm: roundNullable(point.illuminatedMinKm, 1),
    illuminatedMaxKm: roundNullable(point.illuminatedMaxKm, 1),
    rayVertexKm: roundTo(point.rayVertexKm, 1),
  };
}

function compactAerosol(aerosol: AerosolProfile): AerosolProfile {
  return {
    ...aerosol,
    localAod550: roundTo(aerosol.localAod550, 3),
    rayPathMeanAod550: roundTo(aerosol.rayPathMeanAod550, 3),
    scaleHeightKm: roundTo(aerosol.scaleHeightKm, 2),
    surfaceExtinctionKm: roundTo(aerosol.surfaceExtinctionKm, 4),
    equivalentSurfaceHeightKm: roundTo(aerosol.equivalentSurfaceHeightKm, 2),
    hygroscopicFactor: roundTo(aerosol.hygroscopicFactor, 3),
    hazePenaltyPct: roundTo(aerosol.hazePenaltyPct, 1),
    verticalCurve: aerosol.verticalCurve.map((pt) => ({
      altitudeKm: roundTo(pt.altitudeKm, 2),
      extinctionKm: roundTo(pt.extinctionKm, 4),
      cumulativeAodUp: roundTo(pt.cumulativeAodUp, 3),
    })),
    bandAod: aerosol.bandAod.map((band) => ({
      minKm: roundTo(band.minKm, 2),
      maxKm: roundTo(band.maxKm, 2),
      aod: roundTo(band.aod, 3),
    })),
  };
}

function compactClouds(clouds: CloudAnalysis): CloudAnalysis {
  return {
    ...clouds,
    cloudBaseKm: roundTo(clouds.cloudBaseKm, 2),
    cloudTopKm: roundTo(clouds.cloudTopKm, 2),
    equivalentCloudBaseKm: roundTo(clouds.equivalentCloudBaseKm, 2),
    maxPenetrationKm: roundTo(clouds.maxPenetrationKm, 1),
    cloudEdgeDistanceKm: roundNullable(clouds.cloudEdgeDistanceKm, 1),
    cloudEdgeElevationDeg: roundNullable(clouds.cloudEdgeElevationDeg, 2),
    localCloudCoverPct: roundTo(clouds.localCloudCoverPct, 1),
    blockingCloudPct: roundTo(clouds.blockingCloudPct, 1),
    highCloudPct: roundTo(clouds.highCloudPct, 1),
    midCloudPct: roundTo(clouds.midCloudPct, 1),
    lowCloudPct: roundTo(clouds.lowCloudPct, 1),
    cloudBaseTempC: roundNullable(clouds.cloudBaseTempC, 1),
    cloudTopTempC: roundNullable(clouds.cloudTopTempC, 1),
  };
}

function compactEventForecast(event: EventForecast): EventForecast {
  return {
    ...event,
    geometry: {
      ...event.geometry,
      azimuthDeg: roundTo(event.geometry.azimuthDeg, 2),
      linearSpeedKmMin: roundTo(event.geometry.linearSpeedKmMin, 2),
      declinationDeg: roundTo(event.geometry.declinationDeg, 2),
    },
    vividnessIndex: roundTo(event.vividnessIndex, 3),
    rawVividnessIndex: roundTo(event.rawVividnessIndex, 3),
    probabilityPct: roundTo(event.probabilityPct, 1),
    aerosol: compactAerosol(event.aerosol),
    clouds: compactClouds(event.clouds),
    timeline: event.timeline.map(compactTimelinePoint),
    peakPoint: compactTimelinePoint(event.peakPoint),
    crossSection: compactCrossSection(event.crossSection),
    columns: event.columns.map(compactColumn),
    uncertainty: {
      ...event.uncertainty,
      score: roundTo(event.uncertainty.score, 1),
      factors: {
        saturationMargin: {
          ...event.uncertainty.factors.saturationMargin,
          valueC: roundTo(event.uncertainty.factors.saturationMargin.valueC, 1),
        },
        boundaryGradient: {
          ...event.uncertainty.factors.boundaryGradient,
          gradientPctPer100km: roundTo(
            event.uncertainty.factors.boundaryGradient.gradientPctPer100km,
            1,
          ),
        },
        azimuthWind: {
          ...event.uncertainty.factors.azimuthWind,
          speedMs: roundTo(event.uncertainty.factors.azimuthWind.speedMs, 1),
        },
        blockingClutter: {
          ...event.uncertainty.factors.blockingClutter,
          blockingPct: roundTo(
            event.uncertainty.factors.blockingClutter.blockingPct,
            1,
          ),
        },
      },
    },
    shootBrief: {
      ...event.shootBrief,
      durationMin: roundTo(event.shootBrief.durationMin, 0),
      bearingDeg: roundTo(event.shootBrief.bearingDeg, 1),
    },
  };
}

function compactCitySnapshot(
  snap: PreloadedCitySnapshot,
): PreloadedCitySnapshot {
  return {
    ...snap,
    gfsEvents: snap.gfsEvents.map(compactEventForecast),
    ecmwfEvents: snap.ecmwfEvents
      ? snap.ecmwfEvents.map(compactEventForecast)
      : undefined,
  };
}

function findSunsetVividness(
  events: readonly EventForecast[] | undefined,
  dayIndex: 0 | 1,
): number | undefined {
  if (!events) return undefined;
  const match = events.find(
    (ev) => ev.geometry.dayIndex === dayIndex && ev.geometry.kind === 'sunset',
  );
  return match ? roundTo(match.vividnessIndex, 3) : undefined;
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || msg.toLowerCase().includes('rate limit');
}

async function fetchCityWithRetries(
  city: LocationPoint,
): Promise<PreloadedCitySnapshot> {
  let lastError: unknown = new Error('Unknown snapshot fetch failure');

  for (let attempt = 0; attempt <= MAX_CITY_RETRIES; attempt++) {
    try {
      return await fetchLiveCitySnapshotData(city);
    } catch (err) {
      lastError = err;
      if (attempt >= MAX_CITY_RETRIES) {
        break;
      }

      const rateLimited = isRateLimitError(err);
      const pauseMs = rateLimited
        ? RATE_LIMIT_PAUSE_MS
        : TRANSIENT_ERROR_PAUSE_MS * (attempt + 1);
      const label = rateLimited ? 'HTTP 429 rate limit' : 'transient error';
      const detail = err instanceof Error ? err.message : String(err);
      console.warn(
        `  [retry ${attempt + 1}/${MAX_CITY_RETRIES}] ${city.slug ?? city.name} hit ${label} (${detail}); waiting ${Math.round(pauseMs / 1000)}s...`,
      );
      await sleep(pauseMs);
    }
  }

  throw lastError;
}

async function readExistingManifest(
  manifestPath: string,
): Promise<SnapshotManifest | null> {
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SnapshotManifest>;
    if (parsed && Array.isArray(parsed.cities)) {
      return parsed as SnapshotManifest;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeManifestAtomic(
  manifestPath: string,
  manifestCityBySlug: ReadonlyMap<string, SnapshotManifestCity>,
  timestampMs: number,
): Promise<SnapshotManifest> {
  // Order manifest cities canonically according to PRELOADED_CITIES.
  const orderedManifestCities: SnapshotManifestCity[] = [];
  for (const catalogCity of PRELOADED_CITIES) {
    if (!catalogCity.slug) continue;
    const entry = manifestCityBySlug.get(catalogCity.slug);
    if (entry) {
      orderedManifestCities.push(entry);
    }
  }

  const activeSlot = getActiveRefreshSlot(timestampMs);
  const nextScheduledUpdateMs = getNextRefreshTimestampMs(timestampMs);

  const manifest: SnapshotManifest = {
    version: 1,
    generatedAtMs: timestampMs,
    slotId: activeSlot.id,
    nextScheduledUpdateMs,
    scheduleJst: REFRESH_SCHEDULE_JST_STRINGS,
    cities: orderedManifestCities,
  };

  const tmpPath = `${manifestPath}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(tmpPath, manifestPath);
  return manifest;
}

function formatScore(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(2)
    : '  - ';
}

function padRight(text: string, width: number): string {
  return text.length >= width
    ? text.slice(0, width)
    : text + ' '.repeat(width - text.length);
}

function padLeft(text: string, width: number): string {
  return text.length >= width
    ? text
    : ' '.repeat(width - text.length) + text;
}

function printSummaryTable(
  results: readonly CityRunResult[],
  slotLabel: string,
  totalElapsedMs: number,
): void {
  const header = [
    padRight('Slug', 15),
    padRight('City', 23),
    padLeft('D0 GFS', 7),
    padLeft('D0 EC', 7),
    padLeft('D1 GFS', 7),
    padLeft('D1 EC', 7),
    padLeft('Size', 9),
    padRight('Status', 10),
  ].join(' | ');

  const divider = '-'.repeat(header.length);

  console.log('');
  console.log(divider);
  console.log(`RosySky Snapshot Summary — ${slotLabel}`);
  console.log(divider);
  console.log(header);
  console.log(divider);

  let totalBytes = 0;
  let okCount = 0;

  for (const r of results) {
    if (r.ok) {
      okCount++;
      totalBytes += r.sizeBytes;
    }
    const sizeStr = r.ok ? `${(r.sizeBytes / 1024).toFixed(1)} KB` : '-';
    const statusStr = r.ok ? 'OK' : 'FAILED';
    console.log(
      [
        padRight(r.slug, 15),
        padRight(r.name, 23),
        padLeft(formatScore(r.todayGfs), 7),
        padLeft(formatScore(r.todayEcmwf), 7),
        padLeft(formatScore(r.tomorrowGfs), 7),
        padLeft(formatScore(r.tomorrowEcmwf), 7),
        padLeft(sizeStr, 9),
        padRight(statusStr, 10),
      ].join(' | '),
    );
  }

  console.log(divider);
  console.log(
    `Completed ${okCount}/${results.length} cities | Total JSON: ${(totalBytes / 1024).toFixed(1)} KB | Elapsed: ${(totalElapsedMs / 1000).toFixed(1)}s`,
  );
  console.log(divider);
}

async function main(): Promise<void> {
  process.env.SNAPSHOT_BATCH_MODE = '1';

  const options = parseCliArgs(process.argv.slice(2));
  if (options.showHelp) {
    printUsage();
    return;
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(scriptDir, '..');
  const dataDir = path.join(projectRoot, 'public', 'data');
  const citiesDir = path.join(dataDir, 'cities');
  const manifestPath = path.join(dataDir, 'manifest.json');

  let targetCities: LocationPoint[] = PRELOADED_CITIES;
  if (options.citiesFilter && options.citiesFilter.length > 0) {
    const filterSet = new Set(options.citiesFilter);
    const knownSlugs = new Set(
      PRELOADED_CITIES.map((c) => c.slug).filter((s): s is string =>
        Boolean(s),
      ),
    );
    const unknown = options.citiesFilter.filter((s) => !knownSlugs.has(s));
    if (unknown.length > 0) {
      console.error(`Unknown city slug(s): ${unknown.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    targetCities = PRELOADED_CITIES.filter(
      (c) => c.slug && filterSet.has(c.slug),
    );
  }

  await mkdir(citiesDir, { recursive: true });

  const runStartMs = Date.now();
  const activeSlotStart = getActiveRefreshSlot(runStartMs);
  console.log(
    `[generate-snapshots] Starting ${targetCities.length} city snapshots for slot "${activeSlotStart.id}" (${activeSlotStart.labelEn}), delay=${options.delayMs}ms...`,
  );

  const existingManifest = await readExistingManifest(manifestPath);
  const manifestCityBySlug = new Map<string, SnapshotManifestCity>();
  const preloadedCitySlugs = new Set(
    PRELOADED_CITIES.map((city) => city.slug).filter(
      (slug): slug is string => Boolean(slug),
    ),
  );
  if (existingManifest) {
    for (const existing of existingManifest.cities) {
      if (preloadedCitySlugs.has(existing.slug)) {
        manifestCityBySlug.set(existing.slug, existing);
      }
    }
  }

  const results: CityRunResult[] = [];

  for (let i = 0; i < targetCities.length; i++) {
    const city = targetCities[i];
    const slug = city.slug ?? city.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const cityStartMs = Date.now();

    console.log(
      `[${i + 1}/${targetCities.length}] Fetching ${slug} (${city.name}, ${city.lat.toFixed(2)}, ${city.lon.toFixed(2)})...`,
    );

    try {
      const rawSnapshot = await fetchCityWithRetries(city);
      const compact = compactCitySnapshot(rawSnapshot);
      const jsonStr = JSON.stringify(compact);
      const outPath = path.join(citiesDir, `${slug}.json`);
      await writeFile(outPath, jsonStr, 'utf8');

      const sizeBytes = Buffer.byteLength(jsonStr, 'utf8');
      const todayGfs = findSunsetVividness(compact.gfsEvents, 0);
      const todayEcmwf = findSunsetVividness(compact.ecmwfEvents, 0);
      const tomorrowGfs = findSunsetVividness(compact.gfsEvents, 1);
      const tomorrowEcmwf = findSunsetVividness(compact.ecmwfEvents, 1);

      manifestCityBySlug.set(slug, {
        slug,
        name: city.name,
        nameZh: city.nameZh,
        nameJa: city.nameJa,
        region: city.region,
        country: city.country,
        lat: city.lat,
        lon: city.lon,
        elevationM: compact.location.elevationM ?? city.elevationM,
        timezone: compact.timezone,
        generatedAtMs: compact.generatedAtMs,
        slotId: compact.slotId,
        todaySunsetVividness: todayGfs,
        tomorrowSunsetVividness: tomorrowGfs,
      });

      // Persist manifest.json incrementally after every city so partial runs are always safely saved.
      await writeManifestAtomic(manifestPath, manifestCityBySlug, Date.now());

      const elapsedMs = Date.now() - cityStartMs;
      console.log(
        `  -> saved ${slug}.json (${(sizeBytes / 1024).toFixed(1)} KB, ${(elapsedMs / 1000).toFixed(1)}s) | D0 Sunset: GFS ${formatScore(todayGfs)} / EC ${formatScore(todayEcmwf)} | D1 Sunset: GFS ${formatScore(tomorrowGfs)}`,
      );

      results.push({
        slug,
        name: city.name,
        ok: true,
        sizeBytes,
        elapsedMs,
        todayGfs,
        todayEcmwf,
        tomorrowGfs,
        tomorrowEcmwf,
      });
    } catch (err) {
      const elapsedMs = Date.now() - cityStartMs;
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`  !! FAILED ${slug}: ${errorMsg}`);
      results.push({
        slug,
        name: city.name,
        ok: false,
        sizeBytes: 0,
        elapsedMs,
        error: errorMsg,
      });
    }

    if (i < targetCities.length - 1 && options.delayMs > 0) {
      await sleep(options.delayMs);
    }
  }

  const finishedAtMs = Date.now();
  const activeSlotEnd = getActiveRefreshSlot(finishedAtMs);
  await writeManifestAtomic(manifestPath, manifestCityBySlug, finishedAtMs);

  printSummaryTable(results, activeSlotEnd.labelEn, finishedAtMs - runStartMs);

  const failedCount = results.filter((r) => !r.ok).length;
  if (failedCount === results.length || (options.citiesFilter && failedCount > 0)) {
    process.exitCode = 1;
  } else if (failedCount > 0) {
    console.warn(
      `[generate-snapshots] Warning: ${failedCount} city snapshot(s) failed; retained previous manifest entries if available.`,
    );
  }
}

await main();
