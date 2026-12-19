import type {
  AerosolBand,
  AerosolProfile,
  AerosolVerticalPoint,
  AodGrade,
  AtmosphericColumn,
  EventKind,
} from './types.ts';

/** SunsetBot Ch. 1.3 & 4.1 empirical extinction cutoff defining optical equivalent surface height h_x */
export const BETA_X_CUTOFF_KM = 0.02;

const MAX_EQUIVALENT_SURFACE_KM = 4.5;
const AEROSOL_BANDS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.5],
  [0.5, 1.5],
  [1.5, 3.0],
  [3.0, 6.0],
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function findLocalColumn(columns: AtmosphericColumn[]): AtmosphericColumn {
  let best = columns[0];
  let bestAbs = Math.abs(best.distanceKm);
  for (let i = 1; i < columns.length; i++) {
    const absD = Math.abs(columns[i].distanceKm);
    if (absD < bestAbs) {
      bestAbs = absD;
      best = columns[i];
    }
  }
  return best;
}

/**
 * Low-level relative humidity representative of boundary-layer aerosol swelling
 * (65% surface 2m RH + 35% 925 hPa RH when available).
 */
export function getColumnLowLevelRh(col: AtmosphericColumn): number {
  const rh2m = clamp(Number.isFinite(col.rh2m) ? col.rh2m : 50, 0, 100);
  const level925 = col.levels.find((lv) => lv.pressureHpa === 925);
  if (level925 && Number.isFinite(level925.rh)) {
    const rh925 = clamp(level925.rh, 0, 100);
    return 0.65 * rh2m + 0.35 * rh925;
  }
  return rh2m;
}

/**
 * SunsetBot Ch. 2.4 aerosol hygroscopic growth amplification factor from low-level RH (%):
 * - RH <= 60%: 1.0
 * - 60% < RH <= 85%: smooth rise up to 1.65
 * - RH > 85%: rapid fog/haze amplification up to 2.20
 */
export function computeHygroscopicFactor(rhPct: number): number {
  const rh = clamp(rhPct, 0, 100);
  if (rh <= 60) {
    return 1.0;
  }
  if (rh <= 85) {
    const t = (rh - 60) / 25;
    return 1.0 + 0.65 * t ** 1.35;
  }
  const t = clamp((rh - 85) / 15, 0, 1);
  return 1.65 + 0.55 * t ** 1.15;
}

/**
 * Classify CAMS 550nm AOD according to SunsetBot Table 2.3 thresholds.
 */
export function classifyAodGrade(aod550: number): AodGrade {
  if (aod550 < 0.1) return 'crystal';
  if (aod550 < 0.2) return 'very_clear';
  if (aod550 < 0.3) return 'clear';
  if (aod550 < 0.5) return 'moderate';
  if (aod550 < 0.8) return 'hazy';
  return 'severe';
}

function rayPathWeight(distanceKm: number): number {
  if (distanceKm < 0 || distanceKm > 450) {
    return 0;
  }
  if (distanceKm === 0) {
    return 0.7;
  }
  if (distanceKm >= 100 && distanceKm <= 300) {
    return 1.6;
  }
  if (distanceKm >= 50 && distanceKm <= 350) {
    return 1.3;
  }
  return 0.8;
}

/**
 * Analyze vertical aerosol extinction profile, optical equivalent surface height h_x,
 * hygroscopic amplification, and haze vividness penalty along the solar ray corridor.
 */
export function analyzeAerosolProfile(
  columns: AtmosphericColumn[],
  kind: EventKind,
): AerosolProfile {
  if (columns.length === 0) {
    throw new Error('analyzeAerosolProfile requires at least one AtmosphericColumn');
  }

  const localCol = findLocalColumn(columns);
  const localAod550 = Math.max(
    0.01,
    Number.isFinite(localCol.aod550) ? localCol.aod550 : 0.15,
  );

  // Ray-path weighted mean AOD across 0..450 km (heaviest in 50..350 km tangent zone)
  let aodWeightedSum = 0;
  let aodWeightTotal = 0;
  for (const col of columns) {
    const w = rayPathWeight(col.distanceKm);
    if (w > 0 && Number.isFinite(col.aod550)) {
      aodWeightedSum += Math.max(0.01, col.aod550) * w;
      aodWeightTotal += w;
    }
  }
  const rayPathMeanAod550 =
    aodWeightTotal > 0 ? aodWeightedSum / aodWeightTotal : localAod550;

  // Estimate aerosol scale height h_a in [0.5, 4.0] km from PBL height and diurnal mixing
  const nearPathCols = columns.filter(
    (c) => c.distanceKm >= 0 && c.distanceKm <= 250 && Number.isFinite(c.pblHeightM) && c.pblHeightM > 0,
  );
  const localPblM =
    Number.isFinite(localCol.pblHeightM) && localCol.pblHeightM > 0
      ? localCol.pblHeightM
      : 1200;
  const nearPathPblM =
    nearPathCols.length > 0
      ? nearPathCols.reduce((acc, c) => acc + c.pblHeightM, 0) / nearPathCols.length
      : localPblM;
  const blendedPblM = 0.6 * localPblM + 0.4 * nearPathPblM;
  const diurnalFactor = kind === 'sunrise' ? 0.8 : 1.15;
  const scaleHeightKm = clamp((blendedPblM / 1000) * 0.9 * diurnalFactor, 0.5, 4.0);

  // Hygroscopic swelling from surface & 925 hPa RH over local + near-corridor (0..250 km)
  const rhCols = columns.filter((c) => c.distanceKm >= 0 && c.distanceKm <= 250);
  let rhSum = 0;
  let rhWeight = 0;
  for (const col of rhCols) {
    const w = col.distanceKm === 0 ? 1.5 : 1.0;
    rhSum += getColumnLowLevelRh(col) * w;
    rhWeight += w;
  }
  const effectiveLowRh =
    rhWeight > 0 ? rhSum / rhWeight : getColumnLowLevelRh(localCol);
  const hygroscopicFactor = computeHygroscopicFactor(effectiveLowRh);

  const effectiveAod = rayPathMeanAod550 * hygroscopicFactor;
  const surfaceExtinctionKm = effectiveAod / scaleHeightKm;
  const equivalentSurfaceHeightKm =
    surfaceExtinctionKm > BETA_X_CUTOFF_KM
      ? clamp(
          scaleHeightKm * Math.log(surfaceExtinctionKm / BETA_X_CUTOFF_KM),
          0,
          MAX_EQUIVALENT_SURFACE_KM,
        )
      : 0;

  // Vertical extinction curve 0.00..6.00 km at 0.25 km steps (25 points)
  const verticalCurve: AerosolVerticalPoint[] = [];
  for (let i = 0; i <= 24; i++) {
    const altitudeKm = i * 0.25;
    const decay = Math.exp(-altitudeKm / scaleHeightKm);
    verticalCurve.push({
      altitudeKm,
      extinctionKm: surfaceExtinctionKm * decay,
      cumulativeAodUp: effectiveAod * decay,
    });
  }

  // Layer-integrated AOD in 4 altitude bands
  const bandAod: AerosolBand[] = AEROSOL_BANDS.map(([minKm, maxKm]) => ({
    minKm,
    maxKm,
    aod:
      effectiveAod *
      (Math.exp(-minKm / scaleHeightKm) - Math.exp(-maxKm / scaleHeightKm)),
  }));

  const grade = classifyAodGrade(rayPathMeanAod550);
  const hazePenaltyPct = clamp((1 - Math.exp(-0.95 * effectiveAod)) * 100, 0, 95);

  return {
    localAod550,
    rayPathMeanAod550,
    scaleHeightKm,
    surfaceExtinctionKm,
    equivalentSurfaceHeightKm,
    hygroscopicFactor,
    hazePenaltyPct,
    grade,
    verticalCurve,
    bandAod,
  };
}
