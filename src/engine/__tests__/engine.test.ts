import { describe, expect, it } from 'vitest';
import {
  analyzeAerosolProfile,
  BETA_X_CUTOFF_KM,
  buildEventForecast,
  classifyAodGrade,
  classifyClouds,
  classifyVividnessTier,
  computeHygroscopicFactor,
  computeRayPathCoordinates,
  computeSolarEvent,
  computeSolarPosition,
  destinationPoint,
  EARTH_RADIUS_KM,
  evaluateUncertainty,
  lineOfSightAltitudeKm,
  maxPenetrationDistanceKm,
  parabolaRayAltitudeKm,
  predictOpticalPhenomena,
  PRESSURE_LEVELS,
  RAY_SAMPLE_DISTANCES_KM,
  STANDARD_PRESSURE_ALTITUDE_KM,
  vividnessToProbability,
  type AtmosphericColumn,
  type PressureSample,
  type RayCloudSummary,
} from '../index.ts';

interface ColumnProfileOptions {
  aod550?: number;
  rh2m?: number;
  temp2m?: number;
  pblHeightM?: number;
  precipMm?: number;
  cape?: number;
  elevationM?: number;
  windSpeedMs?: number;
  windDirDeg?: number;
  cloudFn?: (distanceKm: number, altKm: number) => {
    cloudCover: number;
    rh: number;
    tempOffsetC?: number;
    dewSpreadC?: number;
  };
  /** When true, zero out pressure-level cloudCover to simulate ECMWF RH-only profiles */
  omitPressureCloudCover?: boolean;
}

function makeStandardColumns(
  lat: number,
  lon: number,
  azimuthDeg: number,
  opts: ColumnProfileOptions = {},
): AtmosphericColumn[] {
  const coords = computeRayPathCoordinates(
    lat,
    lon,
    azimuthDeg,
    RAY_SAMPLE_DISTANCES_KM,
  );
  const aod550 = opts.aod550 ?? 0.12;
  const rh2m = opts.rh2m ?? 52;
  const temp2m = opts.temp2m ?? 22;
  const pblHeightM = opts.pblHeightM ?? 1300;
  const precipMm = opts.precipMm ?? 0;
  const cape = opts.cape ?? 50;
  const elevationM = opts.elevationM ?? 10;
  const windSpeedMs = opts.windSpeedMs ?? 10;
  const windDirDeg = opts.windDirDeg ?? azimuthDeg;

  return coords.map(({ distanceKm, lat: cLat, lon: cLon }) => {
    const levels: PressureSample[] = PRESSURE_LEVELS.map((pressureHpa) => {
      const altitudeKm = STANDARD_PRESSURE_ALTITUDE_KM[pressureHpa];
      const baseTempC = temp2m - 6.5 * altitudeKm;
      const custom = opts.cloudFn
        ? opts.cloudFn(distanceKm, altitudeKm)
        : { cloudCover: 0, rh: 35 };
      const tempC = baseTempC + (custom.tempOffsetC ?? 0);
      const rh = custom.rh;
      // Approximate dew-point spread from RH unless explicitly provided
      const spread =
        custom.dewSpreadC !== undefined
          ? custom.dewSpreadC
          : Math.max(0.2, (100 - rh) / 5);
      const dewPointC = tempC - spread;

      return {
        pressureHpa,
        altitudeKm,
        tempC,
        dewPointC,
        rh,
        cloudCover: opts.omitPressureCloudCover ? 0 : custom.cloudCover,
        windSpeedMs,
        windDirDeg,
      };
    });

    const rawCloudForLayer = (minAlt: number, maxAlt: number): number => {
      let maxCf = 0;
      for (const pressureHpa of PRESSURE_LEVELS) {
        const alt = STANDARD_PRESSURE_ALTITUDE_KM[pressureHpa];
        if (alt >= minAlt && alt < maxAlt) {
          const cf = opts.cloudFn ? opts.cloudFn(distanceKm, alt).cloudCover : 0;
          if (cf > maxCf) maxCf = cf;
        }
      }
      return maxCf;
    };

    const cloudLow = rawCloudForLayer(0, 2.0);
    const cloudMid = rawCloudForLayer(2.0, 6.0);
    const cloudHigh = rawCloudForLayer(6.0, 18.0);
    const cloudTotal = Math.max(cloudLow, cloudMid, cloudHigh);

    return {
      distanceKm,
      lat: cLat,
      lon: cLon,
      elevationM,
      temp2m,
      rh2m,
      dewPoint2m: temp2m - Math.max(0.5, (100 - rh2m) / 5),
      cloudTotal,
      cloudLow,
      cloudMid,
      cloudHigh,
      visibilityM: aod550 > 0.6 ? 5000 : 24000,
      precipMm,
      cape,
      pblHeightM,
      windSpeed10m: Math.min(windSpeedMs, 6),
      windDir10m: windDirDeg,
      aod550,
      dustUgM3: aod550 * 40,
      pm25UgM3: aod550 * 65,
      pm10UgM3: aod550 * 110,
      levels,
    };
  });
}

describe('SunsetBot Astronomy & Earth Curvature Geometry', () => {
  it('matches SunsetBot Table 1.3 Earth-curvature penetration distances within 0.5 km', () => {
    expect(Math.abs(maxPenetrationDistanceKm(2) - 319.3)).toBeLessThan(0.5);
    expect(Math.abs(maxPenetrationDistanceKm(3) - 391.0)).toBeLessThan(0.5);
    expect(Math.abs(maxPenetrationDistanceKm(6) - 553.0)).toBeLessThan(0.5);
    expect(Math.abs(maxPenetrationDistanceKm(8) - 638.5)).toBeLessThan(0.5);
  });

  it('computes parabolic ray altitude and Ch 1.2.4 line-of-sight altitude accurately', () => {
    expect(parabolaRayAltitudeKm(100, 100, 2.5)).toBeCloseTo(2.5, 6);
    const dHalf = Math.sqrt(2 * EARTH_RADIUS_KM * 6);
    expect(parabolaRayAltitudeKm(dHalf, 0, 0)).toBeCloseTo(6.0, 5);
    expect(lineOfSightAltitudeKm(100, 0)).toBeCloseTo(
      10000 / (2 * EARTH_RADIUS_KM),
      6,
    );
    expect(lineOfSightAltitudeKm(100, 5)).toBeGreaterThan(9.5);
  });

  it('computes destinationPoint and opposite bearing for negative ray distances', () => {
    const north = destinationPoint(31.23, 121.47, 0, 111.195);
    expect(north.lat).toBeCloseTo(32.23, 1);
    expect(north.lon).toBeCloseTo(121.47, 2);

    const path = computeRayPathCoordinates(31.23, 121.47, 270);
    expect(path).toHaveLength(16);
    const back = path.find((p) => p.distanceKm === -100)!;
    const origin = path.find((p) => p.distanceKm === 0)!;
    const fwd = path.find((p) => p.distanceKm === 100)!;
    // Azimuth 270° (West): forward goes West (smaller lon), negative goes East (larger lon)
    expect(fwd.lon).toBeLessThan(origin.lon);
    expect(back.lon).toBeGreaterThan(origin.lon);
  });

  it('computes Shanghai (31.23°N, 121.47°E) summer/winter sunrise/sunset, azimuths, and linear speed v', () => {
    const shLat = 31.23;
    const shLon = 121.47;
    const utc8 = 8 * 3600;

    // Summer solstice: sunrise ~04:50 ENE, sunset ~19:01 WNW
    const summerRise = computeSolarEvent(shLat, shLon, '2026-06-21', 0, 'sunrise', utc8);
    const summerSet = computeSolarEvent(shLat, shLon, '2026-06-21', 0, 'sunset', utc8);
    expect(summerRise.localTimeStr).toMatch(/^04:(4[6-9]|5[0-4])$/);
    expect(summerSet.localTimeStr).toMatch(/^(18:5[7-9]|19:0[0-5])$/);
    expect(summerRise.compassDir).toBe('ENE');
    expect(summerSet.compassDir).toBe('WNW');
    expect(summerSet.linearSpeedKmMin).toBeGreaterThanOrEqual(17);
    expect(summerSet.linearSpeedKmMin).toBeLessThanOrEqual(21);

    // Winter solstice: sunrise ~06:48 ESE, sunset ~16:54 WSW
    const winterRise = computeSolarEvent(shLat, shLon, '2026-12-21', 1, 'sunrise', utc8);
    const winterSet = computeSolarEvent(shLat, shLon, '2026-12-21', 1, 'sunset', utc8);
    expect(winterRise.localTimeStr).toMatch(/^06:(4[4-9]|5[0-3])$/);
    expect(winterSet.localTimeStr).toMatch(/^16:(5[0-9]|4[8-9])$/);
    expect(winterRise.compassDir).toBe('ESE');
    expect(winterSet.compassDir).toBe('WSW');
    expect(winterSet.linearSpeedKmMin).toBeGreaterThanOrEqual(17);
    expect(winterSet.linearSpeedKmMin).toBeLessThanOrEqual(21);

    // Equinox check at 30°N: ~17.8–20.1 km/min
    const eq30 = computeSolarEvent(30.0, 120.0, '2026-03-21', 0, 'sunset', utc8);
    const sol30 = computeSolarEvent(30.0, 120.0, '2026-06-21', 0, 'sunset', utc8);
    expect(sol30.linearSpeedKmMin).toBeGreaterThan(17.5);
    expect(sol30.linearSpeedKmMin).toBeLessThan(18.5);
    expect(eq30.linearSpeedKmMin).toBeGreaterThan(19.5);
    expect(eq30.linearSpeedKmMin).toBeLessThan(20.5);

    // Verify solar elevation near horizon crossing is close to apparent 0° (within ±0.6°)
    const posAtSet = computeSolarPosition(shLat, shLon, summerSet.eventTimestampMs);
    expect(Math.abs(posAtSet.elevationDeg)).toBeLessThan(0.6);
  });

  it('handles high-latitude polar day and polar night gracefully without NaN', () => {
    const polarDay = computeSolarEvent(78.22, 15.63, '2026-06-21', 0, 'sunset', 2 * 3600);
    const polarNight = computeSolarEvent(78.22, 15.63, '2026-12-21', 0, 'sunrise', 1 * 3600);
    expect(Number.isFinite(polarDay.eventTimestampMs)).toBe(true);
    expect(Number.isFinite(polarDay.linearSpeedKmMin)).toBe(true);
    expect(polarDay.localTimeStr).toMatch(/^\d{2}:\d{2}$/);
    expect(Number.isFinite(polarNight.eventTimestampMs)).toBe(true);
    expect(polarNight.localTimeStr).toMatch(/^\d{2}:\d{2}$/);
  });
});

describe('SunsetBot Aerosol Vertical Profile & Equivalent Surface Height h_x', () => {
  it('verifies h_x = max(0, h_a * ln(beta_0 / 0.02)), hygroscopic growth, and Table 2.3 grades', () => {
    const cols = makeStandardColumns(31.23, 121.47, 290, {
      aod550: 0.35,
      rh2m: 50,
      pblHeightM: 1400,
    });
    const sunsetAerosol = analyzeAerosolProfile(cols, 'sunset');
    const sunriseAerosol = analyzeAerosolProfile(cols, 'sunrise');

    // Dry air <= 60% RH -> hygroscopic factor = 1.0
    expect(sunsetAerosol.hygroscopicFactor).toBeCloseTo(1.0, 5);
    expect(sunriseAerosol.scaleHeightKm).toBeLessThan(sunsetAerosol.scaleHeightKm);

    const expectedBeta0 =
      (sunsetAerosol.rayPathMeanAod550 * sunsetAerosol.hygroscopicFactor) /
      sunsetAerosol.scaleHeightKm;
    expect(sunsetAerosol.surfaceExtinctionKm).toBeCloseTo(expectedBeta0, 6);

    const expectedHx = Math.max(
      0,
      sunsetAerosol.scaleHeightKm * Math.log(expectedBeta0 / BETA_X_CUTOFF_KM),
    );
    expect(sunsetAerosol.equivalentSurfaceHeightKm).toBeCloseTo(expectedHx, 5);

    // 25 vertical curve points from 0 to 6 km in 0.25 km steps
    expect(sunsetAerosol.verticalCurve).toHaveLength(25);
    expect(sunsetAerosol.verticalCurve[0].altitudeKm).toBe(0);
    expect(sunsetAerosol.verticalCurve[24].altitudeKm).toBe(6);
    expect(sunsetAerosol.verticalCurve[0].extinctionKm).toBeGreaterThan(
      sunsetAerosol.verticalCurve[12].extinctionKm,
    );

    // 4 altitude bands summing closely to total AOD below 6 km
    expect(sunsetAerosol.bandAod).toHaveLength(4);
    const bandSum = sunsetAerosol.bandAod.reduce((s, b) => s + b.aod, 0);
    const exactBelow6 =
      sunsetAerosol.rayPathMeanAod550 *
      sunsetAerosol.hygroscopicFactor *
      (1 - Math.exp(-6 / sunsetAerosol.scaleHeightKm));
    expect(bandSum).toBeCloseTo(exactBelow6, 5);

    // Hygroscopic factor breakpoints
    expect(computeHygroscopicFactor(55)).toBe(1.0);
    expect(computeHygroscopicFactor(85)).toBeCloseTo(1.65, 3);
    expect(computeHygroscopicFactor(100)).toBeCloseTo(2.2, 3);

    // SunsetBot Table 2.3 AOD grade boundaries
    expect(classifyAodGrade(0.06)).toBe('crystal');
    expect(classifyAodGrade(0.15)).toBe('very_clear');
    expect(classifyAodGrade(0.25)).toBe('clear');
    expect(classifyAodGrade(0.4)).toBe('moderate');
    expect(classifyAodGrade(0.65)).toBe('hazy');
    expect(classifyAodGrade(0.95)).toBe('severe');
  });
});

describe('SunsetBot Radiative Transfer & Vividness Scenario Sanity Checks', () => {
  const shanghaiSunset = computeSolarEvent(
    31.23,
    121.47,
    '2026-07-15',
    0,
    'sunset',
    8 * 3600,
  );

  it('(a) Clear sky (0% clouds) -> vividnessIndex < 0.05 (none/faint)', () => {
    const cols = makeStandardColumns(31.23, 121.47, shanghaiSunset.azimuthDeg, {
      aod550: 0.12,
      rh2m: 48,
      cloudFn: () => ({ cloudCover: 0, rh: 32 }),
    });
    const forecast = buildEventForecast('gfs', shanghaiSunset, cols, 8 * 3600);
    expect(forecast.vividnessIndex).toBeLessThan(0.05);
    expect(['none', 'faint']).toContain(forecast.tier);
    expect(forecast.clouds.primaryGenus).toBe('Clear');
    expect(forecast.timeline).toHaveLength(41);
    expect(forecast.colorStripHex).toHaveLength(12);
  });

  it('(b) Thick overcast wall across 0..650 km -> blocked (vividnessIndex < 0.12)', () => {
    const cols = makeStandardColumns(31.23, 121.47, shanghaiSunset.azimuthDeg, {
      aod550: 0.18,
      rh2m: 78,
      cloudFn: (_dist, alt) => {
        if (alt >= 2.0 && alt <= 8.5) {
          return { cloudCover: 92, rh: 96, dewSpreadC: 0.5 };
        }
        return { cloudCover: 10, rh: 65 };
      },
    });
    const forecast = buildEventForecast('gfs', shanghaiSunset, cols, 8 * 3600);
    expect(forecast.vividnessIndex).toBeLessThan(0.12);
    expect(forecast.clouds.blockingCloudPct).toBeGreaterThan(75);
  });

  it('(c) Textbook As/Ci (6–9 km, 75% local cover, clear 250–650 km, AOD 0.12) -> Big Burn with warm orange/crimson peak', () => {
    const cols = makeStandardColumns(31.23, 121.47, shanghaiSunset.azimuthDeg, {
      aod550: 0.12,
      rh2m: 50,
      pblHeightM: 1200,
      cloudFn: (dist, alt) => {
        if (dist <= 200 && alt >= 5.5 && alt <= 9.5) {
          return { cloudCover: 75, rh: 90, dewSpreadC: 1.0 };
        }
        return { cloudCover: 0, rh: 30 };
      },
    });
    const forecast = buildEventForecast('gfs', shanghaiSunset, cols, 8 * 3600);

    expect(forecast.vividnessIndex).toBeGreaterThanOrEqual(1.1);
    expect(['typical_big', 'premium_big', 'century']).toContain(forecast.tier);
    expect(forecast.probabilityPct).toBeGreaterThanOrEqual(85);

    // Peak sRGB should be vibrant warm orange/crimson (R >> B, R > G)
    const [r, g, b] = forecast.peakPoint.rgb;
    expect(r).toBeGreaterThanOrEqual(190);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(forecast.peakColorHex).toMatch(/^#[0-9A-F]{6}$/);

    // ECMWF RH-derived synthesis on identical atmospheric moisture yields consistent Big Burn
    const ecmwfCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      {
        aod550: 0.12,
        rh2m: 50,
        pblHeightM: 1200,
        omitPressureCloudCover: true,
        cloudFn: (dist, alt) => {
          if (dist <= 200 && alt >= 5.5 && alt <= 9.5) {
            return { cloudCover: 75, rh: 90, dewSpreadC: 1.0 };
          }
          return { cloudCover: 0, rh: 30 };
        },
      },
    );
    const ecmwfForecast = buildEventForecast(
      'ecmwf',
      shanghaiSunset,
      ecmwfCols,
      8 * 3600,
    );
    expect(ecmwfForecast.vividnessIndex).toBeGreaterThanOrEqual(1.0);
  });

  it('(d) Severe haze (AOD 0.95, RH 88%) strongly penalizes the identical textbook cloud geometry', () => {
    const cloudFn = (dist: number, alt: number) => {
      if (dist <= 200 && alt >= 5.5 && alt <= 9.5) {
        return { cloudCover: 75, rh: 90, dewSpreadC: 1.0 };
      }
      return { cloudCover: 0, rh: 30 };
    };

    const cleanCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      { aod550: 0.12, rh2m: 50, cloudFn },
    );
    const hazyCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      { aod550: 0.95, rh2m: 88, cloudFn },
    );

    const cleanForecast = buildEventForecast(
      'gfs',
      shanghaiSunset,
      cleanCols,
      8 * 3600,
    );
    const hazyForecast = buildEventForecast(
      'gfs',
      shanghaiSunset,
      hazyCols,
      8 * 3600,
    );

    expect(hazyForecast.aerosol.grade).toBe('severe');
    expect(hazyForecast.aerosol.hazePenaltyPct).toBeGreaterThan(45);
    expect(hazyForecast.rawVividnessIndex).toBeCloseTo(
      cleanForecast.rawVividnessIndex,
      3,
    );
    expect(hazyForecast.vividnessIndex).toBeLessThan(
      cleanForecast.vividnessIndex * 0.45,
    );
    expect(hazyForecast.vividnessIndex).toBeLessThan(
      hazyForecast.rawVividnessIndex,
    );
  });

  it('scores low stratus (<1.5 km) far lower than mid/high As/Ci and handles sunrise timing symmetrically', () => {
    const lowStratusCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      {
        aod550: 0.12,
        rh2m: 55,
        cloudFn: (dist, alt) =>
          dist <= 150 && alt <= 1.6
            ? { cloudCover: 85, rh: 94 }
            : { cloudCover: 0, rh: 40 },
      },
    );
    const lowForecast = buildEventForecast(
      'gfs',
      shanghaiSunset,
      lowStratusCols,
      8 * 3600,
    );
    expect(lowForecast.vividnessIndex).toBeLessThan(0.3);

    // Sunrise symmetry: twilightMin = +10 corresponds to 10 min BEFORE sunrise (signedOffsetMin = -10)
    const shanghaiSunrise = computeSolarEvent(
      31.23,
      121.47,
      '2026-07-15',
      0,
      'sunrise',
      8 * 3600,
    );
    const sunriseCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunrise.azimuthDeg,
      {
        aod550: 0.12,
        rh2m: 50,
        cloudFn: (dist, alt) =>
          dist <= 200 && alt >= 5.5 && alt <= 9.5
            ? { cloudCover: 75, rh: 90, dewSpreadC: 1.0 }
            : { cloudCover: 0, rh: 30 },
      },
    );
    const sunriseForecast = buildEventForecast(
      'gfs',
      shanghaiSunrise,
      sunriseCols,
      8 * 3600,
    );
    expect(sunriseForecast.id).toBe('day0_sunrise');
    expect(sunriseForecast.vividnessIndex).toBeGreaterThanOrEqual(1.1);
    const t10 = sunriseForecast.timeline.find((p) => p.twilightMin === 10)!;
    expect(t10.signedOffsetMin).toBe(-10);
    expect(sunriseForecast.shootBrief.durationMin).toBeGreaterThan(0);
  });

  it('maps SunsetBot 9-tier vividness boundaries and probability knots accurately', () => {
    expect(classifyVividnessTier(0.0)).toBe('none');
    expect(classifyVividnessTier(0.02)).toBe('faint');
    expect(classifyVividnessTier(0.1)).toBe('small');
    expect(classifyVividnessTier(0.3)).toBe('small_mod');
    expect(classifyVividnessTier(0.5)).toBe('moderate');
    expect(classifyVividnessTier(0.7)).toBe('mod_big');
    expect(classifyVividnessTier(0.9)).toBe('imperfect_big');
    expect(classifyVividnessTier(1.2)).toBe('typical_big');
    expect(classifyVividnessTier(1.7)).toBe('premium_big');
    expect(classifyVividnessTier(2.1)).toBe('century');

    expect(vividnessToProbability(0)).toBe(0);
    expect(vividnessToProbability(0.05)).toBe(9);
    expect(vividnessToProbability(0.2)).toBe(24);
    expect(vividnessToProbability(0.4)).toBe(42);
    expect(vividnessToProbability(0.6)).toBe(56);
    expect(vividnessToProbability(0.8)).toBe(68);
    expect(vividnessToProbability(1.0)).toBe(78);
    expect(vividnessToProbability(1.5)).toBe(90);
    expect(vividnessToProbability(2.0)).toBe(95);
    expect(vividnessToProbability(2.5)).toBe(97);
    expect(vividnessToProbability(3.0)).toBe(97);
  });

  it('occludes 80% high Cs beneath a 95% low-cloud deck (both gridded and sub-grid cloudLow) to vividnessIndex < 0.35', () => {
    const osakaSunset = computeSolarEvent(
      34.69,
      135.5,
      '2026-12-19',
      0,
      'sunset',
      9 * 3600,
    );

    // Case 1: 95% low stratus explicitly resolved on pressure levels underneath 80% high Cs
    const griddedCols = makeStandardColumns(
      34.69,
      135.5,
      osakaSunset.azimuthDeg,
      {
        aod550: 0.15,
        rh2m: 72,
        cloudFn: (dist, alt) => {
          if (dist <= 150 && alt <= 1.6) {
            return { cloudCover: 95, rh: 96 };
          }
          if (dist <= 200 && alt >= 7.0 && alt <= 10.5) {
            return { cloudCover: 80, rh: 90 };
          }
          return { cloudCover: 0, rh: 35 };
        },
      },
    );
    const griddedForecast = buildEventForecast(
      'gfs',
      osakaSunset,
      griddedCols,
      9 * 3600,
    );
    expect(griddedForecast.vividnessIndex).toBeLessThan(0.35);
    expect(griddedForecast.peakPoint.attenuatedLuminance).toBeLessThan(25);

    // Case 2: Thin sub-grid 95% low-cloud deck reported via obsCol.cloudLow beneath 80% high Cs
    const subgridCols = makeStandardColumns(
      34.69,
      135.5,
      osakaSunset.azimuthDeg,
      {
        aod550: 0.12,
        rh2m: 68,
        cloudFn: (dist, alt) => {
          if (dist <= 200 && alt >= 7.0 && alt <= 10.5) {
            return { cloudCover: 80, rh: 90 };
          }
          return { cloudCover: 0, rh: 35 };
        },
      },
    ).map((col) =>
      col.distanceKm <= 100
        ? { ...col, cloudLow: 95, cloudTotal: Math.max(col.cloudTotal, 95) }
        : col,
    );
    const subgridForecast = buildEventForecast(
      'gfs',
      osakaSunset,
      subgridCols,
      9 * 3600,
    );
    expect(subgridForecast.clouds.lowCloudPct).toBeGreaterThanOrEqual(95);
    expect(subgridForecast.vividnessIndex).toBeLessThan(0.35);
    expect(subgridForecast.peakPoint.attenuatedLuminance).toBeLessThan(25);
  });

  it('strongly degrades textbook sunset glow under active precipitation (precipMm = 2.5)', () => {
    const cloudFn = (dist: number, alt: number) => {
      if (dist <= 200 && alt >= 5.5 && alt <= 9.5) {
        return { cloudCover: 75, rh: 90, dewSpreadC: 1.0 };
      }
      return { cloudCover: 0, rh: 30 };
    };

    const dryCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      { aod550: 0.12, rh2m: 50, pblHeightM: 1200, precipMm: 0, cloudFn },
    );
    const rainyCols = makeStandardColumns(
      31.23,
      121.47,
      shanghaiSunset.azimuthDeg,
      { aod550: 0.12, rh2m: 50, pblHeightM: 1200, precipMm: 2.5, cloudFn },
    );

    const dryForecast = buildEventForecast(
      'gfs',
      shanghaiSunset,
      dryCols,
      8 * 3600,
    );
    const rainyForecast = buildEventForecast(
      'gfs',
      shanghaiSunset,
      rainyCols,
      8 * 3600,
    );

    expect(dryForecast.vividnessIndex).toBeGreaterThanOrEqual(1.2);
    expect(rainyForecast.vividnessIndex).toBeLessThan(
      dryForecast.vividnessIndex * 0.35,
    );
    expect(rainyForecast.vividnessIndex).toBeLessThan(0.5);
  });

  it('keeps ordinary partial cirrus (50% high + 45% upstream mid blocking + AOD 0.22) below 1.05 without overclaiming Premium/Century Burn', () => {
    const tokyoSunset = computeSolarEvent(
      35.68,
      139.77,
      '2026-12-19',
      0,
      'sunset',
      9 * 3600,
    );

    const partialCirrusCols = makeStandardColumns(
      35.68,
      139.77,
      tokyoSunset.azimuthDeg,
      {
        aod550: 0.22,
        rh2m: 55,
        cloudFn: (dist, alt) => {
          if (dist <= 200 && alt >= 7.0 && alt <= 11.0) {
            return { cloudCover: 50, rh: 85 };
          }
          if (dist >= 150 && dist <= 500 && alt >= 2.5 && alt <= 5.5) {
            return { cloudCover: 45, rh: 82 };
          }
          return { cloudCover: 0, rh: 35 };
        },
      },
    );
    const forecast = buildEventForecast(
      'gfs',
      tokyoSunset,
      partialCirrusCols,
      9 * 3600,
    );

    expect(forecast.vividnessIndex).toBeLessThan(1.05);
    expect(forecast.vividnessIndex).toBeGreaterThan(0.4);
    expect(['typical_big', 'premium_big', 'century']).not.toContain(
      forecast.tier,
    );
  });
});

describe('WMO Cloud Genus Classification, Optical Phenomena & 4-Factor Uncertainty', () => {
  const geom = computeSolarEvent(31.23, 121.47, '2026-09-23', 0, 'sunset', 8 * 3600);

  it('classifies Ci at T < -38°C, As for thick mid cloud, St < 500m, and Cb deep convection', () => {
    const baseCols = makeStandardColumns(31.23, 121.47, geom.azimuthDeg, {
      aod550: 0.15,
    });
    const aerosol = analyzeAerosolProfile(baseCols, 'sunset');

    const makeSummary = (overrides: Partial<RayCloudSummary>): RayCloudSummary => ({
      cloudBaseKm: 4.0,
      cloudTopKm: 6.5,
      equivalentCloudBaseKm: 3.0,
      maxPenetrationKm: 391,
      cloudEdgeDistanceKm: 200,
      cloudEdgeElevationDeg: 0.5,
      localCloudCoverPct: 70,
      blockingCloudPct: 10,
      highCloudPct: 0,
      midCloudPct: 70,
      lowCloudPct: 0,
      cloudBaseTempC: -12,
      cloudTopTempC: -28,
      hasLowLayer: false,
      hasMidLayer: true,
      hasHighLayer: false,
      ...overrides,
    });

    const ci = classifyClouds(
      baseCols,
      aerosol,
      makeSummary({
        cloudBaseKm: 9.2,
        cloudTopKm: 11.0,
        highCloudPct: 65,
        midCloudPct: 0,
        localCloudCoverPct: 65,
        cloudBaseTempC: -42,
        cloudTopTempC: -54,
        hasMidLayer: false,
        hasHighLayer: true,
      }),
    );
    expect(ci.primaryGenus).toBe('Ci');
    expect(ci.phase).toBe('ice');

    const as = classifyClouds(
      baseCols,
      aerosol,
      makeSummary({
        cloudBaseKm: 3.5,
        cloudTopKm: 5.8,
        midCloudPct: 78,
        localCloudCoverPct: 78,
        cloudBaseTempC: -4,
        cloudTopTempC: -18,
      }),
    );
    expect(as.primaryGenus).toBe('As');

    const st = classifyClouds(
      baseCols,
      aerosol,
      makeSummary({
        cloudBaseKm: 0.4,
        cloudTopKm: 1.0,
        lowCloudPct: 85,
        midCloudPct: 0,
        localCloudCoverPct: 85,
        cloudBaseTempC: 14,
        cloudTopTempC: 10,
        hasLowLayer: true,
        hasMidLayer: false,
      }),
    );
    expect(st.primaryGenus).toBe('St');
    expect(st.phase).toBe('liquid');

    const stormCols = makeStandardColumns(31.23, 121.47, geom.azimuthDeg, {
      aod550: 0.15,
      cape: 1200,
      precipMm: 4.0,
    });
    const cb = classifyClouds(
      stormCols,
      aerosol,
      makeSummary({
        cloudBaseKm: 1.5,
        cloudTopKm: 10.5,
        lowCloudPct: 80,
        midCloudPct: 85,
        highCloudPct: 70,
        localCloudCoverPct: 85,
        cloudBaseTempC: 12,
        cloudTopTempC: -46,
      }),
    );
    expect(cb.primaryGenus).toBe('Cb');
  });

  it('detects Sun Pillar (-15°C cloud base, top > -40°C) and other optical phenomena', () => {
    const cols = makeStandardColumns(31.23, 121.47, geom.azimuthDeg, {
      aod550: 0.28,
      precipMm: 0.3,
      temp2m: 26,
      rh2m: 38,
      cloudFn: (dist, alt) => {
        if (dist <= 150 && alt >= 5.0 && alt <= 7.5) {
          return { cloudCover: 60, rh: 88 };
        }
        return { cloudCover: 0, rh: 35 };
      },
    });
    const aerosol = analyzeAerosolProfile(cols, 'sunset');
    const clouds = classifyClouds(cols, aerosol, {
      cloudBaseKm: 5.5,
      cloudTopKm: 7.8,
      equivalentCloudBaseKm: 4.0,
      maxPenetrationKm: 451,
      cloudEdgeDistanceKm: 180,
      cloudEdgeElevationDeg: 1.0,
      localCloudCoverPct: 60,
      blockingCloudPct: 12,
      highCloudPct: 45,
      midCloudPct: 60,
      lowCloudPct: 0,
      cloudBaseTempC: -15,
      cloudTopTempC: -32,
      hasLowLayer: false,
      hasMidLayer: true,
      hasHighLayer: true,
    });

    const phenomena = predictOpticalPhenomena(cols, clouds, aerosol);
    const ids = phenomena.map((p) => p.id);
    expect(ids).toContain('sun_pillar');
    expect(ids).toContain('mammatus');
    expect(ids).toContain('virga_rainbow');

    // Broken thin supercooled Ac with moderate AOD triggers iridescence + crepuscular_rays; Ci triggers ice_halo
    const acCols = makeStandardColumns(31.23, 121.47, geom.azimuthDeg, {
      aod550: 0.3,
    });
    const acAerosol = analyzeAerosolProfile(acCols, 'sunset');
    const acClouds = classifyClouds(acCols, acAerosol, {
      cloudBaseKm: 4.2,
      cloudTopKm: 5.5,
      equivalentCloudBaseKm: 3.0,
      maxPenetrationKm: 391,
      cloudEdgeDistanceKm: 160,
      cloudEdgeElevationDeg: 1.0,
      localCloudCoverPct: 50,
      blockingCloudPct: 10,
      highCloudPct: 45,
      midCloudPct: 50,
      lowCloudPct: 0,
      cloudBaseTempC: -12,
      cloudTopTempC: -26,
      hasLowLayer: false,
      hasMidLayer: true,
      hasHighLayer: true,
    });
    const acPhenomena = predictOpticalPhenomena(acCols, acClouds, acAerosol).map(
      (p) => p.id,
    );
    expect(acPhenomena).toContain('crepuscular_rays');
    expect(acPhenomena).toContain('iridescence');
    expect(acPhenomena).toContain('ice_halo');
  });

  it('evaluates 4-factor uncertainty wind thresholds (<15 low, 15-30 moderate, >30 m/s high)', () => {
    const makeForecastForWind = (windSpeedMs: number, windDirDeg: number) => {
      const cols = makeStandardColumns(31.23, 121.47, geom.azimuthDeg, {
        aod550: 0.15,
        windSpeedMs,
        windDirDeg,
        cloudFn: (dist, alt) =>
          dist <= 150 && alt >= 5.0 && alt <= 8.0
            ? { cloudCover: 75, rh: 92, dewSpreadC: 0.8 }
            : { cloudCover: 0, rh: 30 },
      });
      const aerosol = analyzeAerosolProfile(cols, 'sunset');
      const clouds = classifyClouds(cols, aerosol, {
        cloudBaseKm: 5.5,
        cloudTopKm: 8.0,
        equivalentCloudBaseKm: 4.5,
        maxPenetrationKm: 478,
        cloudEdgeDistanceKm: 175,
        cloudEdgeElevationDeg: 1.0,
        localCloudCoverPct: 75,
        blockingCloudPct: 8,
        highCloudPct: 75,
        midCloudPct: 75,
        lowCloudPct: 0,
        cloudBaseTempC: -14,
        cloudTopTempC: -30,
        hasLowLayer: false,
        hasMidLayer: true,
        hasHighLayer: true,
      });
      return evaluateUncertainty(cols, clouds, geom);
    };

    const lowWind = makeForecastForWind(10, geom.azimuthDeg);
    const modWind = makeForecastForWind(22, geom.azimuthDeg);
    const highWind = makeForecastForWind(36, geom.azimuthDeg);
    const crossWind = makeForecastForWind(36, (geom.azimuthDeg + 90) % 360);

    expect(lowWind.factors.azimuthWind.level).toBe('low');
    expect(lowWind.factors.azimuthWind.speedMs).toBeCloseTo(10, 0);
    expect(modWind.factors.azimuthWind.level).toBe('moderate');
    expect(modWind.factors.azimuthWind.speedMs).toBeCloseTo(22, 0);
    expect(highWind.factors.azimuthWind.level).toBe('high');
    expect(highWind.factors.azimuthWind.speedMs).toBeCloseTo(36, 0);
    // Perpendicular crosswind contributes ~0 m/s along the solar ray azimuth
    expect(crossWind.factors.azimuthWind.level).toBe('low');
    expect(crossWind.factors.azimuthWind.speedMs).toBeLessThan(2);

    // Check saturation margin & blocking clutter factors on the low-wind clean case
    expect(lowWind.factors.saturationMargin.level).toBe('low');
    expect(lowWind.factors.boundaryGradient.level).toBe('low');
    expect(lowWind.factors.blockingClutter.level).toBe('low');
    expect(lowWind.overall).toBe('low');
  });
});
