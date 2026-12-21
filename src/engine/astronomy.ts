import {
  EARTH_RADIUS_KM,
  RAY_SAMPLE_DISTANCES_KM,
  type EventKind,
  type SolarEventGeometry,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MS_PER_MIN = 60_000;
const MS_PER_DAY = 86_400_000;

/** Apparent sunset/sunrise geometric center depression: 34' refraction + 16' solar semi-diameter */
const SUNRISE_SUNSET_TRUE_ELEV_DEG = -0.833;

const COMPASS_16 = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeDeg360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function normalizeLon180(lonDeg: number): number {
  return ((lonDeg + 540) % 360) - 180;
}

/** Convert an azimuth in degrees [0, 360) to a 16-point compass string. */
export function azimuthToCompass16(azimuthDeg: number): string {
  const norm = normalizeDeg360(azimuthDeg);
  const idx = Math.round(norm / 22.5) % 16;
  return COMPASS_16[idx];
}

/** Format a UTC timestamp in milliseconds to local HH:mm given utcOffsetSeconds. */
export function formatLocalTimeHHMM(
  timestampMs: number,
  utcOffsetSeconds: number,
): string {
  const localMs = timestampMs + utcOffsetSeconds * 1000;
  const roundedMs = Math.round(localMs / MS_PER_MIN) * MS_PER_MIN;
  const d = new Date(roundedMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Exact spherical Earth destination point along a great-circle bearing.
 * Uses R = 6371.393 km. Negative distances step in the opposite bearing.
 */
export function destinationPoint(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  if (distanceKm === 0) {
    return { lat, lon: normalizeLon180(lon) };
  }

  const actualBearing = distanceKm < 0 ? normalizeDeg360(bearingDeg + 180) : normalizeDeg360(bearingDeg);
  const actualDistance = Math.abs(distanceKm);

  const phi1 = lat * DEG_TO_RAD;
  const lambda1 = lon * DEG_TO_RAD;
  const theta = actualBearing * DEG_TO_RAD;
  const delta = actualDistance / EARTH_RADIUS_KM;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinDelta = Math.sin(delta);
  const cosDelta = Math.cos(delta);

  const sinPhi2 = clamp(
    sinPhi1 * cosDelta + cosPhi1 * sinDelta * Math.cos(theta),
    -1,
    1,
  );
  const phi2 = Math.asin(sinPhi2);
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(theta) * sinDelta * cosPhi1,
      cosDelta - sinPhi1 * sinPhi2,
    );

  return {
    lat: phi2 * RAD_TO_DEG,
    lon: normalizeLon180(lambda2 * RAD_TO_DEG),
  };
}

/**
 * Sample great-circle coordinates along the solar azimuth ray path.
 * Negative distances extend behind the observer along (azimuthDeg + 180) % 360.
 */
export function computeRayPathCoordinates(
  lat: number,
  lon: number,
  azimuthDeg: number,
  distancesKm: readonly number[] = RAY_SAMPLE_DISTANCES_KM,
): Array<{ distanceKm: number; lat: number; lon: number }> {
  return distancesKm.map((distanceKm) => {
    if (distanceKm === 0) {
      return { distanceKm: 0, lat, lon: normalizeLon180(lon) };
    }
    const bearing = distanceKm < 0 ? normalizeDeg360(azimuthDeg + 180) : normalizeDeg360(azimuthDeg);
    const pt = destinationPoint(lat, lon, bearing, Math.abs(distanceKm));
    return {
      distanceKm,
      lat: pt.lat,
      lon: pt.lon,
    };
  });
}

/**
 * Saemundsson / Meeus (Eq. 16.4) atmospheric refraction correction (degrees)
 * from true geometric solar elevation, smoothly decaying below -1.5° to avoid singularities.
 */
function atmosphericRefractionDeg(trueElevationDeg: number): number {
  if (trueElevationDeg >= 85) {
    return 0;
  }
  if (trueElevationDeg >= -1.5) {
    const argDeg = trueElevationDeg + 10.3 / (trueElevationDeg + 5.11);
    const refracArcmin = 1.02 / Math.tan(argDeg * DEG_TO_RAD);
    return Math.max(0, refracArcmin / 60);
  }
  // Smooth exponential decay below -1.5° for twilight angles
  const edgeArgDeg = -1.5 + 10.3 / (-1.5 + 5.11);
  const edgeRefracDeg = Math.max(0, 1.02 / Math.tan(edgeArgDeg * DEG_TO_RAD) / 60);
  return edgeRefracDeg * Math.exp((trueElevationDeg + 1.5) / 1.5);
}

interface InternalSolarPosition {
  trueElevationDeg: number;
  elevationDeg: number;
  azimuthDeg: number;
  declinationDeg: number;
}

/**
 * Accurate NOAA / Jean Meeus solar ephemeris.
 * Computes geometric elevation, refraction-corrected apparent elevation,
 * compass azimuth (0=N, 90=E, 180=S, 270=W), and solar declination.
 */
function computeSolarPositionInternal(
  lat: number,
  lon: number,
  timestampMs: number,
): InternalSolarPosition {
  const jd = timestampMs / MS_PER_DAY + 2440587.5;
  const jc = (jd - 2451545.0) / 36525.0;

  const geomMeanLongSunDeg = normalizeDeg360(
    280.46646 + jc * (36000.76983 + 0.0003032 * jc),
  );
  const geomMeanAnomSunDeg = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const eccentEarthOrbit =
    0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);

  const mRad = geomMeanAnomSunDeg * DEG_TO_RAD;
  const sunEqOfCtrDeg =
    Math.sin(mRad) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) +
    Math.sin(2 * mRad) * (0.019993 - 0.000101 * jc) +
    Math.sin(3 * mRad) * 0.000289;

  const sunTrueLongDeg = geomMeanLongSunDeg + sunEqOfCtrDeg;
  const omegaDeg = 125.04 - 1934.136 * jc;
  const sunAppLongDeg =
    sunTrueLongDeg - 0.00569 - 0.00478 * Math.sin(omegaDeg * DEG_TO_RAD);

  const meanObliqEclipticDeg =
    23 +
    (26 +
      (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) /
      60;
  const obliqCorrDeg =
    meanObliqEclipticDeg + 0.00256 * Math.cos(omegaDeg * DEG_TO_RAD);

  const obliqRad = obliqCorrDeg * DEG_TO_RAD;
  const sunAppLongRad = sunAppLongDeg * DEG_TO_RAD;
  const sinDec = clamp(Math.sin(obliqRad) * Math.sin(sunAppLongRad), -1, 1);
  const decRad = Math.asin(sinDec);
  const declinationDeg = decRad * RAD_TO_DEG;

  const varY = Math.tan(obliqRad / 2) ** 2;
  const l0Rad = geomMeanLongSunDeg * DEG_TO_RAD;
  const eqOfTimeMin =
    4 *
    RAD_TO_DEG *
    (varY * Math.sin(2 * l0Rad) -
      2 * eccentEarthOrbit * Math.sin(mRad) +
      4 * eccentEarthOrbit * varY * Math.sin(mRad) * Math.cos(2 * l0Rad) -
      0.5 * varY * varY * Math.sin(4 * l0Rad) -
      1.25 * eccentEarthOrbit * eccentEarthOrbit * Math.sin(2 * mRad));

  const utcMinutes = (((timestampMs / MS_PER_MIN) % 1440) + 1440) % 1440;
  const trueSolarTimeMin =
    (((utcMinutes + eqOfTimeMin + 4 * lon) % 1440) + 1440) % 1440;
  const hourAngleDeg = trueSolarTimeMin / 4 - 180;
  const haRad = hourAngleDeg * DEG_TO_RAD;
  const latRad = lat * DEG_TO_RAD;

  const cosZenith = clamp(
    Math.sin(latRad) * Math.sin(decRad) +
      Math.cos(latRad) * Math.cos(decRad) * Math.cos(haRad),
    -1,
    1,
  );
  const zenithRad = Math.acos(cosZenith);
  const trueElevationDeg = 90 - zenithRad * RAD_TO_DEG;
  const elevationDeg = trueElevationDeg + atmosphericRefractionDeg(trueElevationDeg);

  // Vector azimuth formula avoids quadrant ambiguity near zenith or poles
  const sinAz = -Math.cos(decRad) * Math.sin(haRad);
  const cosAz =
    Math.sin(decRad) * Math.cos(latRad) -
    Math.cos(decRad) * Math.sin(latRad) * Math.cos(haRad);
  const azimuthDeg = normalizeDeg360(Math.atan2(sinAz, cosAz) * RAD_TO_DEG);

  return {
    trueElevationDeg,
    elevationDeg,
    azimuthDeg,
    declinationDeg,
  };
}

/**
 * Compute solar apparent elevation (with atmospheric refraction), azimuth, and declination.
 */
export function computeSolarPosition(
  lat: number,
  lon: number,
  timestampMs: number,
): { elevationDeg: number; azimuthDeg: number; declinationDeg: number } {
  const pos = computeSolarPositionInternal(lat, lon, timestampMs);
  return {
    elevationDeg: pos.elevationDeg,
    azimuthDeg: pos.azimuthDeg,
    declinationDeg: pos.declinationDeg,
  };
}

/**
 * Find crossing time of a target geometric solar elevation within [startMs, endMs].
 * Direction 'rising' looks for e0 < target <= e1; 'setting' looks for e0 >= target > e1.
 * Refines via 20-step bisection (< 0.001 s precision).
 */
function findElevationCrossing(
  lat: number,
  lon: number,
  startMs: number,
  endMs: number,
  targetTrueElevDeg: number,
  direction: 'rising' | 'setting',
  stepMin: number,
  preferredCenterMs?: number,
): number | null {
  const stepMs = stepMin * MS_PER_MIN;
  const brackets: Array<{ t0: number; t1: number; mid: number }> = [];

  let prevT = startMs;
  let prevE = computeSolarPositionInternal(lat, lon, prevT).trueElevationDeg;

  for (let t = startMs + stepMs; t <= endMs + 1; t += stepMs) {
    const curT = Math.min(t, endMs);
    const curE = computeSolarPositionInternal(lat, lon, curT).trueElevationDeg;

    const crossed =
      direction === 'rising'
        ? prevE < targetTrueElevDeg && curE >= targetTrueElevDeg
        : prevE >= targetTrueElevDeg && curE < targetTrueElevDeg;

    if (crossed) {
      brackets.push({ t0: prevT, t1: curT, mid: (prevT + curT) / 2 });
    }
    prevT = curT;
    prevE = curE;
  }

  if (brackets.length === 0) {
    return null;
  }

  let best = brackets[0];
  if (preferredCenterMs !== undefined && brackets.length > 1) {
    for (const b of brackets) {
      if (Math.abs(b.mid - preferredCenterMs) < Math.abs(best.mid - preferredCenterMs)) {
        best = b;
      }
    }
  }

  let lo = best.t0;
  let hi = best.t1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const midE = computeSolarPositionInternal(lat, lon, mid).trueElevationDeg;
    if (direction === 'rising') {
      if (midE < targetTrueElevDeg) {
        lo = mid;
      } else {
        hi = mid;
      }
    } else {
      if (midE >= targetTrueElevDeg) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }
  return (lo + hi) / 2;
}

/** Find timestamp of minimum or maximum solar elevation within [startMs, endMs]. */
function findExtremeElevationTime(
  lat: number,
  lon: number,
  startMs: number,
  endMs: number,
  mode: 'min' | 'max',
): { timestampMs: number; trueElevationDeg: number } {
  const stepMs = 10 * MS_PER_MIN;
  let bestT = startMs;
  let bestE = computeSolarPositionInternal(lat, lon, startMs).trueElevationDeg;

  for (let t = startMs + stepMs; t <= endMs; t += stepMs) {
    const e = computeSolarPositionInternal(lat, lon, t).trueElevationDeg;
    if ((mode === 'min' && e < bestE) || (mode === 'max' && e > bestE)) {
      bestE = e;
      bestT = t;
    }
  }

  // Refine with 1-minute search around coarse extremum
  const refineStart = Math.max(startMs, bestT - stepMs);
  const refineEnd = Math.min(endMs, bestT + stepMs);
  for (let t = refineStart; t <= refineEnd; t += MS_PER_MIN) {
    const e = computeSolarPositionInternal(lat, lon, t).trueElevationDeg;
    if ((mode === 'min' && e < bestE) || (mode === 'max' && e > bestE)) {
      bestE = e;
      bestT = t;
    }
  }

  return { timestampMs: bestT, trueElevationDeg: bestE };
}

/**
 * Compute sunrise or sunset geometry, twilight windows, azimuth, and SunsetBot linear speed.
 * Handles polar day/night gracefully by falling back to solar minimum/maximum elevation time.
 */
export function computeSolarEvent(
  lat: number,
  lon: number,
  dateISO: string,
  dayIndex: SolarEventGeometry['dayIndex'],
  kind: EventKind,
  utcOffsetSeconds: number,
): SolarEventGeometry {
  const [yearStr, monthStr, dayStr] = dateISO.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const localMidnightUtcMs =
    Date.UTC(year, month - 1, day, 0, 0, 0) - utcOffsetSeconds * 1000;
  const localDayEndUtcMs = localMidnightUtcMs + MS_PER_DAY;
  const direction = kind === 'sunrise' ? 'rising' : 'setting';

  let eventTimestampMs = findElevationCrossing(
    lat,
    lon,
    localMidnightUtcMs,
    localDayEndUtcMs,
    SUNRISE_SUNSET_TRUE_ELEV_DEG,
    direction,
    10,
  );

  // Polar day or polar night fallback
  if (eventTimestampMs === null) {
    const minPt = findExtremeElevationTime(
      lat,
      lon,
      localMidnightUtcMs,
      localDayEndUtcMs,
      'min',
    );
    const maxPt = findExtremeElevationTime(
      lat,
      lon,
      localMidnightUtcMs,
      localDayEndUtcMs,
      'max',
    );

    if (minPt.trueElevationDeg >= SUNRISE_SUNSET_TRUE_ELEV_DEG) {
      // Polar day: sun never sets; anchor near lowest grazing dip
      eventTimestampMs = minPt.timestampMs;
    } else {
      // Polar night: sun never rises; anchor near highest twilight peak
      eventTimestampMs = maxPt.timestampMs;
    }
  }

  const eventPos = computeSolarPositionInternal(lat, lon, eventTimestampMs);

  // Sunset / sunrise linear speed v = |-R * d(phi)/dt| in km/min over ±2 min around crossing
  const dtMin = 2;
  const posBefore = computeSolarPosition(
    lat,
    lon,
    eventTimestampMs - dtMin * MS_PER_MIN,
  );
  const posAfter = computeSolarPosition(
    lat,
    lon,
    eventTimestampMs + dtMin * MS_PER_MIN,
  );
  const dPhiRad = (posAfter.elevationDeg - posBefore.elevationDeg) * DEG_TO_RAD;
  const rawLinearSpeed = Math.abs(-EARTH_RADIUS_KM * (dPhiRad / (2 * dtMin)));
  const linearSpeedKmMin = Math.max(1.0, rawLinearSpeed);

  // Search ±4 hours around main event for Golden Hour (-4°..+6°) & Blue Hour (-6°..-4°)
  const windowHalfMs = 4 * 60 * MS_PER_MIN;
  const searchStart = eventTimestampMs - windowHalfMs;
  const searchEnd = eventTimestampMs + windowHalfMs;

  const findBound = (targetDeg: number, fallbackOffsetMin: number): number => {
    const crossing = findElevationCrossing(
      lat,
      lon,
      searchStart,
      searchEnd,
      targetDeg,
      direction,
      5,
      eventTimestampMs,
    );
    return crossing ?? eventTimestampMs + fallbackOffsetMin * MS_PER_MIN;
  };

  let goldenHourStartMs: number;
  let goldenHourEndMs: number;
  let blueHourStartMs: number;
  let blueHourEndMs: number;

  if (kind === 'sunset') {
    goldenHourStartMs = findBound(6, -32);
    goldenHourEndMs = findBound(-4, 18);
    blueHourStartMs = goldenHourEndMs;
    blueHourEndMs = findBound(-6, 28);
  } else {
    blueHourStartMs = findBound(-6, -28);
    blueHourEndMs = findBound(-4, -18);
    goldenHourStartMs = blueHourEndMs;
    goldenHourEndMs = findBound(6, 32);
  }

  return {
    dateISO,
    dayIndex,
    kind,
    eventTimestampMs,
    localTimeStr: formatLocalTimeHHMM(eventTimestampMs, utcOffsetSeconds),
    goldenHourStartStr: formatLocalTimeHHMM(goldenHourStartMs, utcOffsetSeconds),
    goldenHourEndStr: formatLocalTimeHHMM(goldenHourEndMs, utcOffsetSeconds),
    blueHourStartStr: formatLocalTimeHHMM(blueHourStartMs, utcOffsetSeconds),
    blueHourEndStr: formatLocalTimeHHMM(blueHourEndMs, utcOffsetSeconds),
    azimuthDeg: eventPos.azimuthDeg,
    compassDir: azimuthToCompass16(eventPos.azimuthDeg),
    linearSpeedKmMin,
    declinationDeg: eventPos.declinationDeg,
  };
}

/**
 * SunsetBot Ch. 1.2 parabolic Earth-curvature ray path altitude (km):
 * h(l) = (l - l_0)^2 / (2R) + h_0
 */
export function parabolaRayAltitudeKm(
  distanceKm: number,
  vertexKm: number,
  baseOffsetKm = 0,
): number {
  const dl = distanceKm - vertexKm;
  return (dl * dl) / (2 * EARTH_RADIUS_KM) + baseOffsetKm;
}

/**
 * SunsetBot Ch. 1.2.4 observer line-of-sight altitude (km) at distance l and elevation angle theta:
 * h_los(l) = l * tan(theta) + l^2 / (2R)
 */
export function lineOfSightAltitudeKm(
  distanceKm: number,
  elevationDeg: number,
): number {
  const rad = elevationDeg * DEG_TO_RAD;
  return (
    distanceKm * Math.tan(rad) +
    (distanceKm * distanceKm) / (2 * EARTH_RADIUS_KM)
  );
}

/**
 * Maximum Earth-curvature penetration chord for a cloud base at height h (km) (SunsetBot Table 1.3):
 * d_max = 2 * sqrt(2 * R * h)
 */
export function maxPenetrationDistanceKm(cloudBaseKm: number): number {
  if (cloudBaseKm <= 0) {
    return 0;
  }
  return 2 * Math.sqrt(2 * EARTH_RADIUS_KM * cloudBaseKm);
}
