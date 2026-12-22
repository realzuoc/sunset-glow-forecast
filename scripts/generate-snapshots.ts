#!/usr/bin/env node
/**
 * RosySky Scheduled Preloaded Snapshot Generator (Node 22 native TypeScript)
 *
 * Usage:
 *   node scripts/generate-snapshots.ts
 *   node scripts/generate-snapshots.ts --cities=tokyo,osaka,kawaguchiko
 *   node scripts/generate-snapshots.ts --delay-ms=4000
 */

import { appendFile, mkdir, rename, writeFile } from 'node:fs/promises';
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
} from '../src/engine/types.ts';
import { PRELOADED_CITIES } from '../src/services/japanCities.ts';
import { getActiveRefreshSlot } from '../src/services/refreshSchedule.ts';
import { BatchRateLimitError, fetchLiveCitySnapshotData } from '../src/services/weatherApi.ts';
import {
  createManifest,
  inActiveSlot,
  isUsableSnapshot,
  loadSnapshots,
  SNAPSHOT_VERSION,
} from './snapshot-state.ts';
import { Agent, setGlobalDispatcher } from 'undici';

// Open-Meteo silently closes idle keep-alive sockets after a few seconds;
// reusing pooled sockets across the inter-city pause caused ~10s hangs and
// "TypeError: fetch failed" city failures in CI.
setGlobalDispatcher(
  new Agent({
    keepAliveTimeout: 1_000,
    keepAliveMaxTimeout: 1_000,
    connect: { timeout: 15_000 },
  }),
);

// ~113 weighted free-tier calls per city. Leave room for occasional retries.
const DEFAULT_CITY_DELAY_MS = 15_000;
// Allow the last city to finish and the app to build within the 30 min CI timeout.
const MAX_BATCH_MS = 20 * 60_000;

interface CliOptions {
  citiesFilter: string[] | null;
  delayMs: number;
  showHelp: boolean;
  publish: boolean;
  onlyStale: boolean;
  restore: boolean;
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

  return {
    citiesFilter,
    delayMs,
    showHelp,
    publish: argv.includes('--publish'),
    onlyStale: argv.includes('--only-stale'),
    restore: argv.includes('--restore'),
  };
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
      '  --restore                Download all published files without weather requests',
      '  --publish                Seed from Pages and require a complete set for CI',
      '  --only-stale             Keep cities already refreshed in this JST window',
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

async function generateCitySnapshot(city: LocationPoint): Promise<PreloadedCitySnapshot> {
  return compactCitySnapshot(await fetchLiveCitySnapshotData(city));
}

export async function generateSnapshots(
  argv: readonly string[],
  dataDir: string,
  generateCity = generateCitySnapshot,
): Promise<void> {
  const options = parseCliArgs(argv);
  if (options.showHelp) {
    printUsage();
    return;
  }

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
      throw new Error(`Unknown city slug(s): ${unknown.join(', ')}`);
    }
    targetCities = PRELOADED_CITIES.filter(
      (c) => c.slug && filterSet.has(c.slug),
    );
  }

  const usePublishedData = options.publish || options.restore;
  const snapshots = await loadSnapshots(dataDir, usePublishedData);
  const runStartMs = Date.now();
  if (options.restore) {
    targetCities = [];
  } else if (options.onlyStale) {
    targetCities = targetCities.filter((city) => {
      const snap = snapshots.get(city.slug!);
      return snap?.version !== SNAPSHOT_VERSION || !inActiveSlot(snap, runStartMs);
    });
  }

  const slot = getActiveRefreshSlot(runStartMs);
  console.log(
    `[generate-snapshots] ${snapshots.size} reusable files, ${targetCities.length} cities to refresh for ${slot.id} (${slot.jstTimeStr}), delay=${options.delayMs}ms`,
  );

  const results: CityRunResult[] = [];
  let deferred = false;
  for (let i = 0; i < targetCities.length; i++) {
    if (Date.now() - runStartMs >= MAX_BATCH_MS) {
      console.warn('::warning::Batch time limit reached. Remaining cities will be retried at the next check.');
      deferred = true;
      break;
    }
    const city = targetCities[i];
    const slug = city.slug!;
    const cityStartMs = Date.now();

    console.log(
      `[${i + 1}/${targetCities.length}] Fetching ${slug} (${city.name}, ${city.lat.toFixed(2)}, ${city.lon.toFixed(2)})...`,
    );

    try {
      // weatherApi handles bounded request retries. Never repeat a whole city here.
      const compact = await generateCity(city);
      if (!isUsableSnapshot(compact, city, Date.now()) || compact.version !== SNAPSHOT_VERSION) {
        throw new Error('New snapshot is incomplete or has invalid dates');
      }
      snapshots.set(slug, compact);
      const sizeBytes = Buffer.byteLength(JSON.stringify(compact), 'utf8');
      const todayGfs = findSunsetVividness(compact.gfsEvents, 0);
      const todayEcmwf = findSunsetVividness(compact.ecmwfEvents, 0);
      const tomorrowGfs = findSunsetVividness(compact.gfsEvents, 1);
      const tomorrowEcmwf = findSunsetVividness(compact.ecmwfEvents, 1);

      const elapsedMs = Date.now() - cityStartMs;
      console.log(
        `  -> generated ${slug}.json (${(sizeBytes / 1024).toFixed(1)} KB, ${(elapsedMs / 1000).toFixed(1)}s) | D0 Sunset: GFS ${formatScore(todayGfs)} / EC ${formatScore(todayEcmwf)} | D1 Sunset: GFS ${formatScore(tomorrowGfs)}`,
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
      if (err instanceof BatchRateLimitError) {
        console.warn(
          `::warning::Open-Meteo requested ${Math.ceil(err.retryAfterMs / 1000)}s of backoff. Stopping this batch and retaining published files.`,
        );
        deferred = true;
        break;
      }
    }

    if (i < targetCities.length - 1 && options.delayMs > 0) {
      await sleep(options.delayMs);
    }
  }

  // One retry pass for transient failures (e.g., dropped connections) when not rate-limited.
  if (!deferred && results.some((r) => !r.ok)) {
    const failedIndices = results
      .map((r, idx) => (r.ok ? -1 : idx))
      .filter((idx) => idx >= 0);
    for (const idx of failedIndices) {
      if (Date.now() - runStartMs >= MAX_BATCH_MS) {
        console.warn('::warning::Batch time limit reached during retry pass. Remaining cities will be retried at the next check.');
        deferred = true;
        break;
      }
      if (options.delayMs > 0) {
        await sleep(options.delayMs);
      }
      const failed = results[idx];
      const city = targetCities.find((c) => c.slug === failed.slug);
      if (!city) continue;
      const slug = city.slug!;
      const retryStartMs = Date.now();
      console.log(
        `[retry] Retrying ${slug} (${city.name}, ${city.lat.toFixed(2)}, ${city.lon.toFixed(2)})...`,
      );
      try {
        const compact = await generateCity(city);
        if (!isUsableSnapshot(compact, city, Date.now()) || compact.version !== SNAPSHOT_VERSION) {
          throw new Error('New snapshot is incomplete or has invalid dates');
        }
        snapshots.set(slug, compact);
        const sizeBytes = Buffer.byteLength(JSON.stringify(compact), 'utf8');
        const todayGfs = findSunsetVividness(compact.gfsEvents, 0);
        const todayEcmwf = findSunsetVividness(compact.ecmwfEvents, 0);
        const tomorrowGfs = findSunsetVividness(compact.gfsEvents, 1);
        const tomorrowEcmwf = findSunsetVividness(compact.ecmwfEvents, 1);
        const elapsedMs = Date.now() - retryStartMs;
        console.log(
          `  -> recovered ${slug}.json (${(sizeBytes / 1024).toFixed(1)} KB, ${(elapsedMs / 1000).toFixed(1)}s) | D0 Sunset: GFS ${formatScore(todayGfs)} / EC ${formatScore(todayEcmwf)} | D1 Sunset: GFS ${formatScore(tomorrowGfs)}`,
        );
        results[idx] = {
          slug,
          name: city.name,
          ok: true,
          sizeBytes,
          elapsedMs,
          todayGfs,
          todayEcmwf,
          tomorrowGfs,
          tomorrowEcmwf,
        };
      } catch (err) {
        const elapsedMs = Date.now() - retryStartMs;
        const errorMsg = err instanceof Error ? err.message : String(err);
        console.error(`  !! RETRY FAILED ${slug}: ${errorMsg}`);
        results[idx] = {
          slug,
          name: city.name,
          ok: false,
          sizeBytes: 0,
          elapsedMs,
          error: errorMsg,
        };
        if (err instanceof BatchRateLimitError) {
          console.warn(
            `::warning::Open-Meteo requested ${Math.ceil(err.retryAfterMs / 1000)}s of backoff. Stopping retry pass and retaining published files.`,
          );
          deferred = true;
          break;
        }
      }
    }
  }

  const finishedAtMs = Date.now();
  if (results.length) printSummaryTable(results, slot.labelEn, finishedAtMs - runStartMs);
  const succeeded = results.filter((result) => result.ok).length;
  const pending = targetCities.length - succeeded;
  if (pending > 0) {
    if (!options.onlyStale || (!deferred && !succeeded)) {
      throw new Error(`Could not refresh ${pending} requested cities. Keeping the existing deployment.`);
    }
    console.warn(`::warning::${pending} cities still need a refresh. The next scheduled check will retry them.`);
  }

  // Stage the entire Pages artifact only after validating every city, including
  // older files retained during an outage or a targeted manual refresh.
  const manifest = createManifest(snapshots, finishedAtMs, usePublishedData);
  // If the manifest was missing but every file was fresh, publish a repaired
  // manifest. Only suppress a scheduled deployment when nothing could refresh.
  const publish = process.env.GITHUB_EVENT_NAME !== 'schedule' || succeeded > 0 || pending === 0;
  if (options.publish && process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
  }
  if (options.publish && !publish) {
    console.log('[generate-snapshots] No new files. Leaving the current deployment intact.');
    return;
  }
  await mkdir(citiesDir, { recursive: true });
  for (const { slug } of manifest.cities) {
    const outPath = path.join(citiesDir, `${slug}.json`);
    await writeFile(`${outPath}.tmp`, JSON.stringify(snapshots.get(slug)), 'utf8');
    await rename(`${outPath}.tmp`, outPath);
  }
  await writeFile(`${manifestPath}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(`${manifestPath}.tmp`, manifestPath);
  console.log(`[generate-snapshots] Staged ${manifest.cities.length} verified city files and manifest.`);
}

if (import.meta.main) {
  const dataDir = fileURLToPath(new URL('../public/data/', import.meta.url));
  await generateSnapshots(process.argv.slice(2), dataDir);
}
