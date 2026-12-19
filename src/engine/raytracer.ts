import { computeHygroscopicFactor, getColumnLowLevelRh } from './aerosol.ts';
import {
  computeSolarPosition,
  formatLocalTimeHHMM,
  lineOfSightAltitudeKm,
  maxPenetrationDistanceKm,
  parabolaRayAltitudeKm,
} from './astronomy.ts';
import {
  EARTH_RADIUS_KM,
  type AerosolProfile,
  type AtmosphericColumn,
  type BrightnessClass,
  type CrossSectionGrid,
  type GlowTimelinePoint,
  type SolarEventGeometry,
  type VividnessTier,
} from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
const MS_PER_MIN = 60_000;

/** Spectral wavelengths (nm) for 3-band radiative transfer */
const LAMBDA_R = 650;
const LAMBDA_G = 550;
const LAMBDA_B = 450;

const RAYLEIGH_RATIO_R = (LAMBDA_G / LAMBDA_R) ** 4; // ~0.5125
const RAYLEIGH_RATIO_G = 1.0;
const RAYLEIGH_RATIO_B = (LAMBDA_G / LAMBDA_B) ** 4; // ~2.2317

/** 5500 K blackbody relative RGB weights balanced to D65 white */
const SOLAR_5500K_RGB: readonly [number, number, number] = [1.06, 0.98, 0.88];

const RAYLEIGH_SEA_LEVEL_BETA_550 = 0.012; // km^-1
const RAYLEIGH_SCALE_HEIGHT_KM = 8.5;
const UPSTREAM_CLOUD_EXTINCTION_KM = 0.044; // km^-1 per unit (cf/100)^1.6

const GRID_ALT_MAX_KM = 18.0;
const GRID_ALT_STEP_KM = 0.5;
const GRID_ALT_COUNT = 37; // 0.0 .. 18.0 km inclusive

export interface RayCloudSummary {
  cloudBaseKm: number;
  cloudTopKm: number;
  equivalentCloudBaseKm: number;
  maxPenetrationKm: number;
  cloudEdgeDistanceKm: number | null;
  cloudEdgeElevationDeg: number | null;
  localCloudCoverPct: number;
  blockingCloudPct: number;
  highCloudPct: number;
  midCloudPct: number;
  lowCloudPct: number;
  cloudBaseTempC: number | null;
  cloudTopTempC: number | null;
  hasLowLayer: boolean;
  hasMidLayer: boolean;
  hasHighLayer: boolean;
}

export interface RayTraceResult {
  timeline: GlowTimelinePoint[];
  peakPoint: GlowTimelinePoint;
  rawVividnessIndex: number;
  vividnessIndex: number;
  probabilityPct: number;
  tier: VividnessTier;
  peakColorHex: string;
  colorStripHex: string[];
  cloudSummary: RayCloudSummary;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Sundqvist / SunsetBot RH-to-cloud curve (0% at RH=65% ramping smoothly to 95% at RH=96%),
 * accounting for ice-phase supersaturation below -15°C where liquid-water RH is lower.
 */
function rhToSyntheticCloudPct(rhPct: number, tempC: number): number {
  const iceBoost = tempC < -15 ? 1 + clamp((-15 - tempC) / 110, 0, 0.32) : 1.0;
  const effRh = clamp(rhPct * iceBoost, 0, 100);
  if (effRh <= 65) {
    return 0;
  }
  if (effRh >= 96) {
    return clamp(95 + ((effRh - 96) / 4) * 5, 95, 100);
  }
  const u = (effRh - 65) / 31;
  return 95 * u ** 1.4;
}

interface VerticalNode {
  altitudeKm: number;
  rh: number;
  cloudCover: number;
  tempC: number;
}

/**
 * Resolve column pressure-level cloud cover, synthesizing from RH calibrated against
 * cloudLow / cloudMid / cloudHigh when pressure-level cloudCover is unavailable (e.g. ECMWF).
 */
function buildColumnNodes(col: AtmosphericColumn, terrainKm: number): VerticalNode[] {
  const sortedLevels = [...col.levels].sort((a, b) => a.altitudeKm - b.altitudeKm);

  const hasLayerSummaryClouds =
    col.cloudTotal > 5 || col.cloudLow > 5 || col.cloudMid > 5 || col.cloudHigh > 5;
  const hasPressureCloudData = sortedLevels.some(
    (lv) => Number.isFinite(lv.cloudCover) && lv.cloudCover > 0,
  );
  const synthesizeAll = !hasPressureCloudData && hasLayerSummaryClouds;

  const rawCloudByIdx = sortedLevels.map((lv) => {
    if (!synthesizeAll && Number.isFinite(lv.cloudCover) && lv.cloudCover >= 0) {
      return clamp(lv.cloudCover, 0, 100);
    }
    return rhToSyntheticCloudPct(
      Number.isFinite(lv.rh) ? lv.rh : 0,
      Number.isFinite(lv.tempC) ? lv.tempC : 0,
    );
  });

  // Calibrate synthesized RH-derived clouds against layer cloud summaries
  if (synthesizeAll && sortedLevels.length > 0) {
    const calibrateBand = (
      minAlt: number,
      maxAlt: number,
      targetPct: number,
    ): void => {
      const indices: number[] = [];
      for (let i = 0; i < sortedLevels.length; i++) {
        const alt = sortedLevels[i].altitudeKm;
        if (alt >= minAlt && alt < maxAlt) {
          indices.push(i);
        }
      }
      if (indices.length === 0) return;

      const maxRaw = Math.max(...indices.map((idx) => rawCloudByIdx[idx]));
      if (targetPct <= 2) {
        for (const idx of indices) {
          rawCloudByIdx[idx] *= 0.15;
        }
        return;
      }

      if (maxRaw > 1) {
        const scale = targetPct / maxRaw;
        for (const idx of indices) {
          const blended = 0.45 * rawCloudByIdx[idx] + 0.55 * rawCloudByIdx[idx] * scale;
          rawCloudByIdx[idx] = clamp(
            Math.min(blended, Math.max(targetPct * 1.15, rawCloudByIdx[idx])),
            0,
            100,
          );
        }
      } else if (targetPct > 10) {
        // Fallback distribution weighted by level RH when NWP layer cover > 10% despite dry discrete RH
        let bestIdx = indices[0];
        let bestRh = -1;
        for (const idx of indices) {
          if (sortedLevels[idx].rh > bestRh) {
            bestRh = sortedLevels[idx].rh;
            bestIdx = idx;
          }
        }
        const peakAlt = sortedLevels[bestIdx].altitudeKm;
        for (const idx of indices) {
          const dAlt = Math.abs(sortedLevels[idx].altitudeKm - peakAlt);
          rawCloudByIdx[idx] = clamp(targetPct * Math.exp(-(dAlt * dAlt) / 2.5), 0, 100);
        }
      }
    };

    calibrateBand(-1, 2.0, clamp(col.cloudLow, 0, 100));
    calibrateBand(2.0, 6.0, clamp(col.cloudMid, 0, 100));
    calibrateBand(6.0, 20.0, clamp(col.cloudHigh, 0, 100));
  }

  const surfaceRh = clamp(Number.isFinite(col.rh2m) ? col.rh2m : 50, 0, 100);
  const surfaceTemp = Number.isFinite(col.temp2m) ? col.temp2m : 15;
  const surfaceCloud =
    col.cloudLow >= 75 && surfaceRh >= 94 ? clamp(col.cloudLow * 0.9, 0, 100) : 0;

  const nodes: VerticalNode[] = [
    {
      altitudeKm: terrainKm,
      rh: surfaceRh,
      cloudCover: surfaceCloud,
      tempC: surfaceTemp,
    },
  ];

  for (let i = 0; i < sortedLevels.length; i++) {
    const lv = sortedLevels[i];
    if (lv.altitudeKm > terrainKm + 0.05) {
      nodes.push({
        altitudeKm: lv.altitudeKm,
        rh: clamp(Number.isFinite(lv.rh) ? lv.rh : 0, 0, 100),
        cloudCover: clamp(rawCloudByIdx[i], 0, 100),
        tempC: Number.isFinite(lv.tempC) ? lv.tempC : surfaceTemp - 6.5 * lv.altitudeKm,
      });
    }
  }

  return nodes;
}

function interpolateNode(nodes: VerticalNode[], altKm: number): VerticalNode {
  if (nodes.length === 0) {
    return { altitudeKm: altKm, rh: 40, cloudCover: 0, tempC: 15 - 6.5 * altKm };
  }
  if (altKm <= nodes[0].altitudeKm) {
    return { ...nodes[0], altitudeKm: altKm };
  }
  const top = nodes[nodes.length - 1];
  if (altKm >= top.altitudeKm) {
    const dz = altKm - top.altitudeKm;
    const cloudFade =
      altKm >= 15.0
        ? 0
        : top.cloudCover * Math.max(0, 1 - dz / Math.max(0.5, 15.0 - top.altitudeKm));
    return {
      altitudeKm: altKm,
      rh: top.rh * Math.exp(-dz / 2.2),
      cloudCover: clamp(cloudFade, 0, 100),
      tempC: top.tempC,
    };
  }

  for (let i = 0; i < nodes.length - 1; i++) {
    const lo = nodes[i];
    const hi = nodes[i + 1];
    if (altKm >= lo.altitudeKm && altKm <= hi.altitudeKm) {
      const span = Math.max(1e-6, hi.altitudeKm - lo.altitudeKm);
      const t = (altKm - lo.altitudeKm) / span;
      return {
        altitudeKm: altKm,
        rh: lo.rh + (hi.rh - lo.rh) * t,
        cloudCover: lo.cloudCover + (hi.cloudCover - lo.cloudCover) * t,
        tempC: lo.tempC + (hi.tempC - lo.tempC) * t,
      };
    }
  }

  return { ...top, altitudeKm: altKm };
}

/**
 * Build a uniform 0..18 km (0.5 km step, 37 rows) × N-distance atmospheric cross-section grid
 * with interpolated RH, cloud fraction, temperature, and CAMS exponential aerosol extinction.
 */
export function buildCrossSectionGrid(
  columns: AtmosphericColumn[],
  aerosol: AerosolProfile,
): CrossSectionGrid {
  const distancesKm = columns.map((c) => c.distanceKm);
  const altitudesKm: number[] = [];
  for (let i = 0; i < GRID_ALT_COUNT; i++) {
    altitudesKm.push(i * GRID_ALT_STEP_KM);
  }
  const terrainKm = columns.map((c) =>
    Math.max(0, (Number.isFinite(c.elevationM) ? c.elevationM : 0) / 1000),
  );

  const rhGrid: number[][] = Array.from({ length: GRID_ALT_COUNT }, () =>
    new Array<number>(columns.length).fill(0),
  );
  const cloudGrid: number[][] = Array.from({ length: GRID_ALT_COUNT }, () =>
    new Array<number>(columns.length).fill(0),
  );
  const tempGrid: number[][] = Array.from({ length: GRID_ALT_COUNT }, () =>
    new Array<number>(columns.length).fill(0),
  );
  const extinctionGrid: number[][] = Array.from({ length: GRID_ALT_COUNT }, () =>
    new Array<number>(columns.length).fill(0),
  );

  const scaleHeightKm = Math.max(0.5, aerosol.scaleHeightKm);

  for (let dIdx = 0; dIdx < columns.length; dIdx++) {
    const col = columns[dIdx];
    const terr = terrainKm[dIdx];
    const nodes = buildColumnNodes(col, terr);
    const colHyg = computeHygroscopicFactor(getColumnLowLevelRh(col));
    const colAod = Math.max(0.01, Number.isFinite(col.aod550) ? col.aod550 : aerosol.localAod550);
    const colBeta0 = (colAod * colHyg) / scaleHeightKm;

    for (let aIdx = 0; aIdx < GRID_ALT_COUNT; aIdx++) {
      const altKm = altitudesKm[aIdx];
      const sample = interpolateNode(nodes, altKm);
      rhGrid[aIdx][dIdx] = clamp(sample.rh, 0, 100);
      cloudGrid[aIdx][dIdx] = clamp(sample.cloudCover, 0, 100);
      tempGrid[aIdx][dIdx] = sample.tempC;
      extinctionGrid[aIdx][dIdx] =
        colBeta0 * Math.exp(-Math.max(0, altKm - terr) / scaleHeightKm);
    }
  }

  return {
    distancesKm,
    altitudesKm,
    rhGrid,
    cloudGrid,
    tempGrid,
    extinctionGrid,
    terrainKm,
  };
}

/**
 * Exact SunsetBot /map/ 9-tier Vividness classification plus 'none'.
 */
export function classifyVividnessTier(vividness: number): VividnessTier {
  if (vividness < 0.001) return 'none';
  if (vividness < 0.05) return 'faint';
  if (vividness < 0.2) return 'small';
  if (vividness < 0.4) return 'small_mod';
  if (vividness < 0.6) return 'moderate';
  if (vividness < 0.8) return 'mod_big';
  if (vividness < 1.0) return 'imperfect_big';
  if (vividness < 1.5) return 'typical_big';
  if (vividness < 2.0) return 'premium_big';
  return 'century';
}

const PROBABILITY_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0],
  [0.05, 9],
  [0.2, 24],
  [0.4, 42],
  [0.6, 56],
  [0.8, 68],
  [1.0, 78],
  [1.5, 90],
  [2.0, 95],
  [2.5, 97],
];

/**
 * Smooth calibrated mapping from SunsetBot vividness index (0..2.50) to conservative probability (0..97%).
 */
export function vividnessToProbability(vividness: number): number {
  if (vividness <= 0) return 0;
  if (vividness >= 2.5) return 97;

  for (let i = 0; i < PROBABILITY_KNOTS.length - 1; i++) {
    const [x0, y0] = PROBABILITY_KNOTS[i];
    const [x1, y1] = PROBABILITY_KNOTS[i + 1];
    if (vividness >= x0 && vividness <= x1) {
      const t = (vividness - x0) / (x1 - x0);
      // Smooth slight ease-out curve preserving exact knot values and strict monotonicity
      const s = t * t * (3 - 2 * t);
      const val = y0 + (y1 - y0) * (0.65 * t + 0.35 * s);
      return Math.round(clamp(val, 0, 97));
    }
  }
  return 97;
}

function classifyBrightness(transmittance550: number): BrightnessClass {
  if (transmittance550 >= 0.06) return 'bright';
  if (transmittance550 >= 0.008) return 'smoldering';
  if (transmittance550 >= 0.001) return 'dim';
  return 'invisible';
}

/** Fast bilinear lookup on CrossSectionGrid. */
function sampleGrid2D(
  grid: number[][],
  distancesKm: number[],
  distKm: number,
  altKm: number,
): number {
  const nAlt = grid.length;
  const nDist = distancesKm.length;
  if (nAlt === 0 || nDist === 0) return 0;

  const aFloat = clamp(altKm / GRID_ALT_STEP_KM, 0, nAlt - 1);
  const a0 = Math.floor(aFloat);
  const a1 = Math.min(nAlt - 1, a0 + 1);
  const af = aFloat - a0;

  let d0 = 0;
  let d1 = 0;
  let df = 0;

  if (distKm <= distancesKm[0]) {
    d0 = 0;
    d1 = 0;
    df = 0;
  } else if (distKm >= distancesKm[nDist - 1]) {
    d0 = nDist - 1;
    d1 = nDist - 1;
    df = 0;
  } else {
    // Fast path for uniform 50 km spacing; binary search fallback otherwise
    const step = distancesKm.length > 1 ? distancesKm[1] - distancesKm[0] : 50;
    const estIdx = step > 0 ? Math.floor((distKm - distancesKm[0]) / step) : 0;
    if (
      estIdx >= 0 &&
      estIdx < nDist - 1 &&
      distKm >= distancesKm[estIdx] &&
      distKm <= distancesKm[estIdx + 1]
    ) {
      d0 = estIdx;
      d1 = estIdx + 1;
      df = (distKm - distancesKm[d0]) / Math.max(1e-6, distancesKm[d1] - distancesKm[d0]);
    } else {
      let lo = 0;
      let hi = nDist - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (distancesKm[mid] <= distKm) lo = mid;
        else hi = mid;
      }
      d0 = lo;
      d1 = hi;
      df = (distKm - distancesKm[d0]) / Math.max(1e-6, distancesKm[d1] - distancesKm[d0]);
    }
  }

  const v00 = grid[a0][d0];
  const v01 = grid[a0][d1];
  const v10 = grid[a1][d0];
  const v11 = grid[a1][d1];

  const v0 = v00 + (v01 - v00) * df;
  const v1 = v10 + (v11 - v10) * df;
  return v0 + (v1 - v0) * af;
}

function sample1D(values: number[], distancesKm: number[], distKm: number): number {
  const n = distancesKm.length;
  if (n === 0) return 0;
  if (distKm <= distancesKm[0]) return values[0];
  if (distKm >= distancesKm[n - 1]) return values[n - 1];
  for (let i = 0; i < n - 1; i++) {
    if (distKm >= distancesKm[i] && distKm <= distancesKm[i + 1]) {
      const t =
        (distKm - distancesKm[i]) /
        Math.max(1e-6, distancesKm[i + 1] - distancesKm[i]);
      return values[i] + (values[i + 1] - values[i]) * t;
    }
  }
  return values[n - 1];
}

function linearToSrgbChannel(c: number): number {
  const clamped = clamp(c, 0, 1);
  if (clamped <= 0.0031308) {
    return 12.92 * clamped;
  }
  return 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function rgbToHex(rgb: [number, number, number]): string {
  const [r, g, b] = rgb;
  return (
    '#' +
    [r, g, b]
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * Convert transmitted 5500 K solar spectrum (T_650, T_550, T_450) to authentic sRGB glow color.
 */
function spectrumToGlowColor(
  tR: number,
  tG: number,
  tB: number,
  twilightMin: number,
  attenuatedLuminance: number,
  hazePenaltyPct: number,
): { rgb: [number, number, number]; hex: string } {
  // Dark / clear / blocked fallback: realistic deep twilight sky tint
  if (attenuatedLuminance < 1.5 || tR < 1e-5) {
    const duskT = clamp((twilightMin + 5) / 40, 0, 1);
    const r = Math.round(58 - 34 * duskT);
    const g = Math.round(74 - 44 * duskT);
    const b = Math.round(104 - 56 * duskT);
    const rgb: [number, number, number] = [r, g, b];
    return { rgb, hex: rgbToHex(rgb) };
  }

  let linR = SOLAR_5500K_RGB[0] * tR;
  let linG = SOLAR_5500K_RGB[1] * tG;
  let linB = SOLAR_5500K_RGB[2] * tB;

  // Diffuse Rayleigh twilight sky ambient fill adds natural magenta/rose undertone at deep twilight
  const skyFill =
    0.006 *
    Math.exp(-Math.max(0, twilightMin) / 18) *
    (1 - 0.65 * clamp(hazePenaltyPct / 100, 0, 1));
  linR += skyFill * 0.14;
  linG += skyFill * 0.18;
  linB += skyFill * 0.48;

  const maxLin = Math.max(linR, linG, linB, 1e-6);
  let nr = linR / maxLin;
  let ng = linG / maxLin;
  let nb = linB / maxLin;

  // Heavy Mie aerosol veiling luminance desaturates glow toward murky brownish-gray
  const hazeDesat = clamp((hazePenaltyPct - 28) / 82, 0, 0.56);
  nr = nr * (1 - hazeDesat) + 0.48 * hazeDesat;
  ng = ng * (1 - hazeDesat) + 0.40 * hazeDesat;
  nb = nb * (1 - hazeDesat) + 0.36 * hazeDesat;

  const brightScale = clamp(
    0.24 + 0.76 * (attenuatedLuminance / 100) ** 0.52,
    0.24,
    1.0,
  );

  const r = Math.round(linearToSrgbChannel(nr * brightScale) * 255);
  const g = Math.round(linearToSrgbChannel(ng * brightScale) * 255);
  const b = Math.round(linearToSrgbChannel(nb * brightScale) * 255);
  const rgb: [number, number, number] = [
    clamp(r, 0, 255),
    clamp(g, 0, 255),
    clamp(b, 0, 255),
  ];
  return { rgb, hex: rgbToHex(rgb) };
}

/**
 * Inspect local and sunward cross-section to determine primary cloud base/top,
 * cloud-edge distance & elevation angle, and upstream blocking cloud fraction.
 */
function analyzeCloudGeometry(
  crossSection: CrossSectionGrid,
  columns: AtmosphericColumn[],
  aerosol: AerosolProfile,
): RayCloudSummary {
  const { distancesKm, altitudesKm, cloudGrid, rhGrid, tempGrid } = crossSection;

  let localIdx = 0;
  let bestAbs = Math.abs(distancesKm[0]);
  for (let i = 1; i < distancesKm.length; i++) {
    if (Math.abs(distancesKm[i]) < bestAbs) {
      bestAbs = Math.abs(distancesKm[i]);
      localIdx = i;
    }
  }
  const localCol = columns[localIdx];

  // Local weighted vertical cloud profile across [-50, 0, +50] km
  const localProfile = altitudesKm.map((_, aIdx) => {
    const cf0 = cloudGrid[aIdx][localIdx];
    const cfBack = localIdx > 0 ? cloudGrid[aIdx][localIdx - 1] : cf0;
    const cfFwd = localIdx < distancesKm.length - 1 ? cloudGrid[aIdx][localIdx + 1] : cf0;
    return 0.2 * cfBack + 0.55 * cf0 + 0.25 * cfFwd;
  });

  // Layer-band peak cloud covers locally
  let lowMax = 0;
  let midMax = 0;
  let highMax = 0;
  for (let aIdx = 0; aIdx < altitudesKm.length; aIdx++) {
    const alt = altitudesKm[aIdx];
    const cf = localProfile[aIdx];
    if (alt < 2.0) lowMax = Math.max(lowMax, cf);
    else if (alt < 6.0) midMax = Math.max(midMax, cf);
    else if (alt <= 14.5) highMax = Math.max(highMax, cf);
  }

  const lowCloudPct = clamp(Math.max(localCol.cloudLow, lowMax), 0, 100);
  const midCloudPct = clamp(Math.max(localCol.cloudMid, midMax), 0, 100);
  const highCloudPct = clamp(Math.max(localCol.cloudHigh, highMax), 0, 100);
  const localCloudCoverPct = clamp(
    Math.max(localCol.cloudTotal, lowCloudPct, midCloudPct, highCloudPct),
    0,
    100,
  );

  const hasLowLayer = lowCloudPct >= 20;
  const hasMidLayer = midCloudPct >= 20;
  const hasHighLayer = highCloudPct >= 20;

  // Identify contiguous cloud layers in local vertical profile
  interface DetectedLayer {
    baseKm: number;
    topKm: number;
    peakCf: number;
    integratedCf: number;
  }

  const detectLayers = (threshold: number): DetectedLayer[] => {
    const layers: DetectedLayer[] = [];
    let startIdx = -1;
    for (let aIdx = 0; aIdx < altitudesKm.length; aIdx++) {
      const alt = altitudesKm[aIdx];
      const inLayer = alt <= 15.0 && localProfile[aIdx] >= threshold;
      if (inLayer && startIdx === -1) {
        startIdx = aIdx;
      } else if (!inLayer && startIdx !== -1) {
        const endIdx = aIdx - 1;
        let peakCf = 0;
        let sumCf = 0;
        for (let k = startIdx; k <= endIdx; k++) {
          peakCf = Math.max(peakCf, localProfile[k]);
          sumCf += localProfile[k];
        }
        layers.push({
          baseKm: altitudesKm[startIdx],
          topKm: altitudesKm[endIdx],
          peakCf,
          integratedCf: sumCf,
        });
        startIdx = -1;
      }
    }
    if (startIdx !== -1) {
      const endIdx = altitudesKm.length - 1;
      let peakCf = 0;
      let sumCf = 0;
      for (let k = startIdx; k <= endIdx; k++) {
        peakCf = Math.max(peakCf, localProfile[k]);
        sumCf += localProfile[k];
      }
      layers.push({
        baseKm: altitudesKm[startIdx],
        topKm: altitudesKm[endIdx],
        peakCf,
        integratedCf: sumCf,
      });
    }
    return layers;
  };

  let layers = detectLayers(20);
  if (layers.length === 0) {
    layers = detectLayers(10);
  }

  let cloudBaseKm = 0;
  let cloudTopKm = 0;
  let cloudBaseTempC: number | null = null;
  let cloudTopTempC: number | null = null;

  if (layers.length > 0 && localCloudCoverPct >= 12) {
    // Pick primary visual layer: solid low overcast (>=65%) dominates visibility;
    // otherwise prefer substantial mid/high canvas layers over minor low puffs
    let bestLayer = layers[0];
    let bestScore = -1;
    for (const layer of layers) {
      const isLow = layer.baseKm < 2.0;
      const altitudeWeight =
        isLow && layer.peakCf < 65 ? 0.55 : layer.baseKm >= 2.5 ? 1.2 : 1.0;
      const score = (layer.peakCf * 1.4 + layer.integratedCf * 0.45) * altitudeWeight;
      if (score > bestScore) {
        bestScore = score;
        bestLayer = layer;
      }
    }

    cloudBaseKm = Math.max(0.15, bestLayer.baseKm);
    cloudTopKm = Math.max(bestLayer.topKm, cloudBaseKm + 0.5);
    cloudBaseTempC = sampleGrid2D(tempGrid, distancesKm, 0, cloudBaseKm);
    cloudTopTempC = sampleGrid2D(tempGrid, distancesKm, 0, cloudTopKm);
  } else if (localCloudCoverPct >= 15) {
    // Fallback when NWP reports total/band cloud cover without discrete pressure-level peak
    if (highCloudPct >= midCloudPct && highCloudPct >= lowCloudPct && highCloudPct >= 15) {
      cloudBaseKm = 8.0;
      cloudTopKm = 10.5;
    } else if (midCloudPct >= lowCloudPct && midCloudPct >= 15) {
      cloudBaseKm = 4.0;
      cloudTopKm = 6.0;
    } else {
      cloudBaseKm = 0.8;
      cloudTopKm = 1.8;
    }
    cloudBaseTempC = sampleGrid2D(tempGrid, distancesKm, 0, cloudBaseKm);
    cloudTopTempC = sampleGrid2D(tempGrid, distancesKm, 0, cloudTopKm);
  }

  const equivalentCloudBaseKm =
    cloudBaseKm > 0
      ? Math.max(0, cloudBaseKm - aerosol.equivalentSurfaceHeightKm)
      : 0;
  const maxPenetrationKm = maxPenetrationDistanceKm(equivalentCloudBaseKm);

  // Cloud-edge distance |l|: scan sunward for where cloud layer drops below 45% (or RH < 80%)
  let cloudEdgeDistanceKm: number | null = null;
  let cloudEdgeElevationDeg: number | null = null;

  if (localCloudCoverPct >= 20 && cloudBaseKm > 0) {
    const bandMin = Math.max(0.5, cloudBaseKm - 1.5);
    const bandMax = Math.min(14.5, cloudTopKm + 1.5);

    const bandCloudAt = (dIdx: number): { maxCf: number; maxRh: number } => {
      let maxCf = 0;
      let maxRh = 0;
      for (let aIdx = 0; aIdx < altitudesKm.length; aIdx++) {
        const alt = altitudesKm[aIdx];
        if (alt >= bandMin && alt <= bandMax) {
          maxCf = Math.max(maxCf, cloudGrid[aIdx][dIdx]);
          maxRh = Math.max(maxRh, rhGrid[aIdx][dIdx]);
        }
      }
      return { maxCf, maxRh };
    };

    let prevDist = 0;
    let prevCf = bandCloudAt(localIdx).maxCf;
    for (let dIdx = localIdx + 1; dIdx < distancesKm.length; dIdx++) {
      const dist = distancesKm[dIdx];
      const { maxCf, maxRh } = bandCloudAt(dIdx);
      const isClearEdge = maxCf < 45 && (maxCf < 30 || maxRh < 80);
      if (isClearEdge) {
        // Linear interpolation to exact 45% crossing
        if (prevCf > 45 && prevCf > maxCf) {
          const frac = clamp((prevCf - 45) / (prevCf - maxCf), 0, 1);
          cloudEdgeDistanceKm = Math.round(prevDist + frac * (dist - prevDist));
        } else {
          cloudEdgeDistanceKm = dist;
        }
        break;
      }
      prevDist = dist;
      prevCf = maxCf;
    }

    if (cloudEdgeDistanceKm !== null && cloudEdgeDistanceKm > 0) {
      const tanTheta =
        (cloudBaseKm -
          (cloudEdgeDistanceKm * cloudEdgeDistanceKm) / (2 * EARTH_RADIUS_KM)) /
        cloudEdgeDistanceKm;
      cloudEdgeElevationDeg = Math.atan(tanTheta) * RAD_TO_DEG;
    }
  }

  // Upstream blocking cloud cover in the sunward ray corridor (150..550 km):
  // Inside the local canvas edge, only sub-base clouds (< cloudBaseKm - 1 km) act as blockers;
  // beyond the cloud edge (or when no clearing edge exists), all clouds along the ray envelope block.
  const blockingCeilingKm = Math.max(cloudBaseKm + 1.0, 6.0);
  let blockWeightedSum = 0;
  let blockWeightTotal = 0;
  let blockPeak = 0;

  for (let dIdx = 0; dIdx < distancesKm.length; dIdx++) {
    const d = distancesKm[dIdx];
    if (d < 150 || d > 550) continue;

    const distWeight = d >= 200 && d <= 450 ? 1.5 : 0.9;
    const withinCanvas =
      cloudEdgeDistanceKm !== null && d <= cloudEdgeDistanceKm && cloudBaseKm >= 2.0;
    const colCeilingKm = withinCanvas
      ? Math.max(0.5, cloudBaseKm - 1.2)
      : blockingCeilingKm;

    let colMaxBlock = 0;
    for (let aIdx = 0; aIdx < altitudesKm.length; aIdx++) {
      const alt = altitudesKm[aIdx];
      if (alt >= 0.5 && alt <= colCeilingKm) {
        colMaxBlock = Math.max(colMaxBlock, cloudGrid[aIdx][dIdx]);
      }
    }
    blockWeightedSum += colMaxBlock * distWeight;
    blockWeightTotal += distWeight;
    blockPeak = Math.max(blockPeak, colMaxBlock);
  }

  const meanBlock = blockWeightTotal > 0 ? blockWeightedSum / blockWeightTotal : 0;
  const blockingCloudPct = clamp(0.75 * meanBlock + 0.25 * blockPeak, 0, 100);

  return {
    cloudBaseKm,
    cloudTopKm,
    equivalentCloudBaseKm,
    maxPenetrationKm,
    cloudEdgeDistanceKm,
    cloudEdgeElevationDeg,
    localCloudCoverPct,
    blockingCloudPct,
    highCloudPct,
    midCloudPct,
    lowCloudPct,
    cloudBaseTempC,
    cloudTopTempC,
    hasLowLayer,
    hasMidLayer,
    hasHighLayer,
  };
}

const FULL_SKY_DOME_RAD = Math.PI - (10 * Math.PI) / 180; // 170° visible sky above 5° horizon

/**
 * Delta-Eddington forward-scattering scaling factors for tropospheric Mie aerosols
 * (single-scattering albedo w0 ~ 0.88, asymmetry g ~ 0.68):
 * - Incoming solar beam: 1 - w0 * g^2 ≈ 0.59
 * - Diffuse extended cloud-to-observer viewing path: 1 - w0 * g ≈ 0.40
 */
const MIE_BEAM_TRANSPORT_FACTOR = 0.59;
const MIE_VIEW_TRANSPORT_FACTOR = 0.4;

interface CandidateVoxel {
  lTarget: number;
  hTarget: number;
  cf: number;
  elevRad: number;
  angularWeight: number;
  tauViewR550: number;
  tauViewA550: number;
  tauViewCloud: number;
}

/**
 * Weber-Fechner power-shaped twilight brightness perception (0..1.05):
 * Maps physical twilight red/green cloud radiance from faint threshold (~0.0022)
 * to blazing bright twilight glow (~0.14), keeping dim/smoldering light (~0.01) around 0.25–0.32.
 */
function twilightEnergyToPerceptual(energy: number): number {
  const threshold = 0.0022;
  const satRef = 0.14;
  if (energy <= threshold) {
    return 0;
  }
  const rawLog = clamp(
    Math.log10(energy / threshold) / Math.log10(satRef / threshold),
    0,
    1.05,
  );
  return clamp(rawLog ** 1.35, 0, 1.05);
}

/**
 * Trace parabolic solar twilight rays from -5 to +35 min through the 2D atmospheric cross-section,
 * computing 3-band spectral Rayleigh + Mie + Cloud optical depth, sRGB glow color, and
 * SunsetBot-calibrated raw and AOD-adjusted Vividness Index (0.00..2.50).
 */
export function traceSunsetGlow(
  geometry: SolarEventGeometry,
  crossSection: CrossSectionGrid,
  columns: AtmosphericColumn[],
  aerosol: AerosolProfile,
  utcOffsetSeconds: number,
): RayTraceResult {
  const { distancesKm, cloudGrid, extinctionGrid, terrainKm } = crossSection;
  const cloudSummary = analyzeCloudGeometry(crossSection, columns, aerosol);

  const minGridDist = distancesKm[0];
  const maxGridDist = distancesKm[distancesKm.length - 1];
  const obsTerrainKm = sample1D(terrainKm, distancesKm, 0);

  // Ångström exponent alpha decreases in coarse/hazy dust/pollution environments
  const angstromAlpha = clamp(1.45 - 0.65 * aerosol.localAod550, 0.5, 1.5);
  const mieRatioR = (LAMBDA_G / LAMBDA_R) ** angstromAlpha;
  const mieRatioG = 1.0;
  const mieRatioB = (LAMBDA_G / LAMBDA_B) ** angstromAlpha;

  // Locate observer column for local solar position, low-cloud occlusion, and precipitation
  let obsCol = columns[0];
  let minAbsDist = Math.abs(columns[0].distanceKm);
  for (let i = 1; i < columns.length; i++) {
    if (Math.abs(columns[i].distanceKm) < minAbsDist) {
      minAbsDist = Math.abs(columns[i].distanceKm);
      obsCol = columns[i];
    }
  }

  // Physical lower-cloud sky-dome occlusion when a low cloud deck sits beneath a glowing mid/high canvas
  const lowOcclusionFactor =
    cloudSummary.cloudBaseKm >= 2.2 && cloudSummary.lowCloudPct > 20
      ? clamp(
          1 - 0.88 * ((cloudSummary.lowCloudPct - 20) / 80) ** 1.35,
          0.12,
          1.0,
        )
      : 1.0;

  const obsLowCloudPct = clamp(
    Number.isFinite(obsCol.cloudLow) ? obsCol.cloudLow : 0,
    0,
    100,
  );
  const obsLowDeckTrans =
    obsLowCloudPct > 30
      ? clamp(
          1 - 0.88 * ((obsLowCloudPct - 20) / 80) ** 1.35,
          0.12,
          1.0,
        )
      : 1.0;

  // SunsetBot Ch. 2.2: active rain / virga shreds stratiform sunset glow
  const obsPrecipMm = Number.isFinite(obsCol.precipMm) ? obsCol.precipMm : 0;
  const precipFactor = Math.exp(-0.55 * Math.max(0, obsPrecipMm - 0.1));

  // Build visible candidate cloud voxels in [-60, +160] km above observer's 5° horizon line
  const targetStepKm = 10;
  const halfStepKm = targetStepKm * 0.5;
  const targetDistances: number[] = [];
  for (let l = -60; l <= 160; l += targetStepKm) {
    targetDistances.push(l);
  }

  const voxelsByColumn: CandidateVoxel[][] = [];

  for (const lTarget of targetDistances) {
    const absL = Math.abs(lTarget);
    const minVisibleAltKm = lineOfSightAltitudeKm(absL, 5);
    const colVoxels: CandidateVoxel[] = [];
    const dirBias = lTarget >= 0 ? 1.12 : 0.88;

    for (let hTarget = 0.5; hTarget <= 14.5; hTarget += 0.5) {
      if (hTarget < minVisibleAltKm || hTarget <= obsTerrainKm + 0.1) {
        continue;
      }
      const cf = sampleGrid2D(cloudGrid, distancesKm, lTarget, hTarget);
      if (cf < 8) {
        continue;
      }

      const hAboveObs = Math.max(0.2, hTarget - obsTerrainKm);
      const hHorizonAtL =
        obsTerrainKm + (absL * absL) / (2 * EARTH_RADIUS_KM);
      const elevRad =
        absL < 0.1 ? Math.PI / 2 : Math.atan2(hTarget - hHorizonAtL, absL);

      // Exact telescoping angular span subtended in the observer's sky dome (radians)
      const dTheta =
        Math.atan((lTarget + halfStepKm) / hAboveObs) -
        Math.atan((lTarget - halfStepKm) / hAboveObs);
      const angularWeight = Math.max(0.005, dTheta * dirBias);

      // Precompute downward viewing path from (lTarget, hTarget) back to observer (0, obsTerrainKm)
      const viewLenKm = Math.hypot(absL, hAboveObs);
      const viewSteps = 8;
      const dView = viewLenKm / viewSteps;
      const dViewVert = hAboveObs / viewSteps;
      const airmassView = 1 / Math.max(0.28, Math.sin(elevRad));
      let tauViewR550 = 0;
      let tauViewA550 = 0;
      let tauViewCloud = 0;
      let maxLowerCf = 0;

      for (let s = 0; s < viewSteps; s++) {
        const frac = (s + 0.5) / viewSteps;
        const lV = lTarget * frac;
        const hV = obsTerrainKm + (hTarget - obsTerrainKm) * frac;

        tauViewR550 +=
          RAYLEIGH_SEA_LEVEL_BETA_550 *
          Math.exp(-Math.max(0, hV) / RAYLEIGH_SCALE_HEIGHT_KM) *
          dView;
        tauViewA550 +=
          sampleGrid2D(extinctionGrid, distancesKm, lV, hV) * dView;

        if (hV < hTarget - 0.6) {
          const lowerCf = sampleGrid2D(cloudGrid, distancesKm, lV, hV);
          if (lowerCf > 10) {
            // Vertical cloud optical depth (~1.8 km^-1 at 100% overcast, quadratic for broken gaps)
            tauViewCloud += (lowerCf / 100) ** 2.0 * 1.8 * dViewVert * Math.min(2.2, airmassView);
          }
          if (lowerCf > maxLowerCf) {
            maxLowerCf = lowerCf;
          }
        }
      }

      // Solid thin overcast deck (e.g. 95% low stratus) still strongly blocks view of upper layers
      if (maxLowerCf > 50) {
        const deckOcc = ((maxLowerCf - 50) / 50) * 0.85;
        tauViewCloud += -Math.log(Math.max(0.08, 1 - deckOcc));
      }

      // Enforce overhead low-cloud sky-dome occlusion on mid/high voxels so timeline luminance
      // stays physically consistent even when discrete pressure levels under-sample thin stratus
      if (hTarget >= 2.5 && obsLowCloudPct > 30) {
        const effectiveLowTrans = Math.min(lowOcclusionFactor, obsLowDeckTrans);
        const lowDeckTau =
          1.45 *
          -Math.log(Math.max(0.08, effectiveLowTrans)) *
          Math.min(2.2, airmassView);
        tauViewCloud = Math.max(tauViewCloud, lowDeckTau);
      }

      colVoxels.push({
        lTarget,
        hTarget,
        cf,
        elevRad,
        angularWeight,
        tauViewR550,
        tauViewA550,
        tauViewCloud,
      });
    }

    voxelsByColumn.push(colVoxels);
  }

  const timeline: GlowTimelinePoint[] = [];
  const rawAreaSignals: number[] = [];
  const attAreaSignals: number[] = [];
  const rawTwilightMinutes: number[] = [];

  const rayStepKm = 20;

  for (let twilightMin = -5; twilightMin <= 35; twilightMin++) {
    const signedOffsetMin =
      geometry.kind === 'sunset' ? twilightMin : -twilightMin;
    const sampleTs = geometry.eventTimestampMs + signedOffsetMin * MS_PER_MIN;
    const clockLabel = formatLocalTimeHHMM(sampleTs, utcOffsetSeconds);
    const solarElevationDeg = computeSolarPosition(
      obsCol.lat,
      obsCol.lon,
      sampleTs,
    ).elevationDeg;

    const rayVertexKm = geometry.linearSpeedKmMin * twilightMin;

    let rawAreaSum = 0;
    let attAreaSum = 0;
    let illuminatedMinKm: number | null = null;
    let illuminatedMaxKm: number | null = null;

    interface LitColumnSample {
      lTarget: number;
      weight: number;
      attEnergy: number;
      tAttR: number;
      tAttG: number;
      tAttB: number;
    }
    const litColumns: LitColumnSample[] = [];

    for (let cIdx = 0; cIdx < voxelsByColumn.length; cIdx++) {
      const colVoxels = voxelsByColumn[cIdx];
      if (colVoxels.length === 0) continue;

      // Track pre-aerosol raw maximum and aerosol-attenuated maximum independently
      let bestRawScore = 0;
      let bestAttScore = 0;
      let bestAttEnergy = 0;
      let bestAttR = 0;
      let bestAttG = 0;
      let bestAttB = 0;
      let bestAttCf = 0;
      let bestAttWeight = 0;

      for (const voxel of colVoxels) {
        const { lTarget, hTarget } = voxel;
        const hMin =
          hTarget - ((lTarget - rayVertexKm) ** 2) / (2 * EARTH_RADIUS_KM);

        // If vertex is between target and sun and dips below sea level, Earth blocks the ray
        if (rayVertexKm > lTarget && hMin < -0.05) {
          continue;
        }

        const lMax =
          rayVertexKm +
          Math.sqrt(2 * EARTH_RADIUS_KM * Math.max(0.5, 45 - hMin));
        if (lMax <= lTarget) {
          continue;
        }

        let tauR550 = 0;
        let tauA550 = 0;
        let tauCloud = 0;
        let blocked = false;
        let stepIdx = 0;

        for (let l = lTarget; l < lMax; l += rayStepKm) {
          const dl = Math.min(rayStepKm, lMax - l);
          const lMid = l + dl * 0.5;
          const hMid = parabolaRayAltitudeKm(lMid, rayVertexKm, hMin);

          if (lMid >= minGridDist && lMid <= maxGridDist) {
            const terr = sample1D(terrainKm, distancesKm, lMid);
            if (hMid < terr - 0.05) {
              blocked = true;
              break;
            }
          } else if (hMid < -0.05) {
            blocked = true;
            break;
          }

          const slope = (lMid - rayVertexKm) / EARTH_RADIUS_KM;
          const ds = dl * Math.sqrt(1 + slope * slope);

          tauR550 +=
            RAYLEIGH_SEA_LEVEL_BETA_550 *
            Math.exp(-Math.max(0, hMid) / RAYLEIGH_SCALE_HEIGHT_KM) *
            ds;

          if (hMid <= GRID_ALT_MAX_KM) {
            const clampedL = clamp(lMid, minGridDist, maxGridDist);
            tauA550 +=
              sampleGrid2D(extinctionGrid, distancesKm, clampedL, hMid) * ds;

            // Upstream cloud blocking along incoming ray (skip immediate target underside exit)
            if (lMid <= maxGridDist && !(stepIdx === 0 && rayVertexKm > lTarget)) {
              const cfRay = sampleGrid2D(cloudGrid, distancesKm, lMid, hMid);
              if (cfRay > 1) {
                tauCloud +=
                  (cfRay / 100) ** 1.6 * UPSTREAM_CLOUD_EXTINCTION_KM * ds;
                if (tauCloud > 14) {
                  blocked = true;
                  break;
                }
              }
            }
          }
          stepIdx++;
        }

        if (blocked) continue;

        const totalR550 = tauR550 + voxel.tauViewR550;
        const totalA550 =
          tauA550 * MIE_BEAM_TRANSPORT_FACTOR +
          voxel.tauViewA550 * MIE_VIEW_TRANSPORT_FACTOR;
        const totalCloud = tauCloud + voxel.tauViewCloud;

        const tRawR = Math.exp(-(totalR550 * RAYLEIGH_RATIO_R + totalCloud));
        const tRawG = Math.exp(-(totalR550 * RAYLEIGH_RATIO_G + totalCloud));
        const tRawB = Math.exp(-(totalR550 * RAYLEIGH_RATIO_B + totalCloud));

        const tAttR = tRawR * Math.exp(-(totalA550 * mieRatioR));
        const tAttG = tRawG * Math.exp(-(totalA550 * mieRatioG));
        const tAttB = tRawB * Math.exp(-(totalA550 * mieRatioB));

        const rawEnergy = 0.68 * tRawR + 0.28 * tRawG + 0.04 * tRawB;
        const attEnergy = 0.68 * tAttR + 0.28 * tAttG + 0.04 * tAttB;

        const cfVisual = (voxel.cf / 100) ** 0.72;
        const rawContrib =
          voxel.angularWeight * cfVisual * twilightEnergyToPerceptual(rawEnergy);
        const attContrib =
          voxel.angularWeight * cfVisual * twilightEnergyToPerceptual(attEnergy);

        if (rawContrib > bestRawScore) {
          bestRawScore = rawContrib;
        }
        if (attContrib > bestAttScore || (attContrib === bestAttScore && attEnergy > bestAttEnergy)) {
          bestAttScore = attContrib;
          bestAttEnergy = attEnergy;
          bestAttR = tAttR;
          bestAttG = tAttG;
          bestAttB = tAttB;
          bestAttCf = voxel.cf;
          bestAttWeight = voxel.angularWeight * cfVisual;
        }
      }

      rawAreaSum += bestRawScore;
      attAreaSum += bestAttScore;

      if (bestAttEnergy > 1e-4) {
        litColumns.push({
          lTarget: colVoxels[0].lTarget,
          weight: bestAttWeight,
          attEnergy: bestAttEnergy,
          tAttR: bestAttR,
          tAttG: bestAttG,
          tAttB: bestAttB,
        });

        if (bestAttCf >= 15 && (bestAttG >= 0.001 || bestAttR >= 0.008)) {
          if (illuminatedMinKm === null || colVoxels[0].lTarget < illuminatedMinKm) {
            illuminatedMinKm = colVoxels[0].lTarget;
          }
          if (illuminatedMaxKm === null || colVoxels[0].lTarget > illuminatedMaxKm) {
            illuminatedMaxKm = colVoxels[0].lTarget;
          }
        }
      }
    }

    const rawAreaSignal = clamp(rawAreaSum / FULL_SKY_DOME_RAD, 0, 1.15);
    const attAreaSignal = clamp(attAreaSum / FULL_SKY_DOME_RAD, 0, 1.15);

    rawAreaSignals.push(rawAreaSignal);
    attAreaSignals.push(attAreaSignal);
    rawTwilightMinutes.push(twilightMin);

    // Representative top-lit spectral transmittance across illuminated sky columns
    let repT550 = 0;
    let repTR = 0;
    let repTG = 0;
    let repTB = 0;

    if (litColumns.length > 0) {
      litColumns.sort((a, b) => b.attEnergy - a.attEnergy);
      const topCount = Math.max(1, Math.ceil(litColumns.length * 0.3));
      let wSum = 0;
      for (let k = 0; k < topCount; k++) {
        const item = litColumns[k];
        wSum += item.weight;
        repTR += item.tAttR * item.weight;
        repTG += item.tAttG * item.weight;
        repTB += item.tAttB * item.weight;
      }
      if (wSum > 0) {
        repTR /= wSum;
        repTG /= wSum;
        repTB /= wSum;
        repT550 = repTG;
      }
    }

    // Tone-mapped normalized luminances (0..100)
    const rawLuminance = clamp(
      100 * (1 - Math.exp(-2.6 * rawAreaSignal)),
      0,
      100,
    );
    const attenuatedLuminance = clamp(
      100 * (1 - Math.exp(-2.6 * attAreaSignal)),
      0,
      100,
    );

    const brightnessClass = classifyBrightness(repT550);
    const color = spectrumToGlowColor(
      repTR,
      repTG,
      repTB,
      twilightMin,
      attenuatedLuminance,
      aerosol.hazePenaltyPct,
    );

    timeline.push({
      twilightMin,
      signedOffsetMin,
      clockLabel,
      solarElevationDeg,
      rawLuminance: Math.round(rawLuminance * 10) / 10,
      attenuatedLuminance: Math.round(attenuatedLuminance * 10) / 10,
      transmittance550: round3(repT550),
      rgb: color.rgb,
      hex: color.hex,
      illuminatedMinKm,
      illuminatedMaxKm,
      rayVertexKm: Math.round(rayVertexKm * 10) / 10,
      brightnessClass,
    });
  }

  // Select twilight peak point from the twilight window (twilightMin >= 0),
  // preferring post-sunset / pre-sunrise twilight (twilightMin >= 1) over daytime pre-sunset light
  let peakPoint = timeline.find((pt) => pt.twilightMin === 0) ?? timeline[0];
  let bestPeakScore = -1;
  for (const pt of timeline) {
    if (pt.twilightMin < 0) continue;
    const twilightPref = pt.twilightMin >= 1 ? 1.2 : 0.85;
    const score = pt.attenuatedLuminance * twilightPref;
    if (score > bestPeakScore) {
      bestPeakScore = score;
      peakPoint = pt;
    }
  }

  // Cloud canvas optimality factor (sparse clouds = partial canvas; full mid/high As/Cs = optimal; solid low stratus = poor)
  const localCov = cloudSummary.localCloudCoverPct;
  let canvasFactor: number;
  if (localCov < 5) {
    canvasFactor = 0;
  } else if (localCov < 15) {
    canvasFactor = ((localCov - 5) / 10) * 0.28;
  } else if (localCov < 40) {
    canvasFactor = 0.28 + ((localCov - 15) / 25) * 0.34;
  } else if (localCov < 75) {
    canvasFactor = 0.62 + ((localCov - 40) / 35) * 0.42;
  } else if (localCov <= 92) {
    canvasFactor =
      cloudSummary.cloudBaseKm >= 2.5
        ? 1.04 + 0.06 * Math.sin(((localCov - 75) / 17) * Math.PI)
        : 0.7;
  } else {
    canvasFactor = cloudSummary.cloudBaseKm >= 2.5 ? 0.98 : 0.42;
  }

  // Cloud-base altitude bonus per SunsetBot Ch. 1.2 / 2.1 (mid/high As/Cs score highest;
  // ultra-high wispy Ci tapers gently to reflect lower cloud optical reflectance)
  const hCb = cloudSummary.cloudBaseKm;
  let altitudeFactor: number;
  if (hCb <= 0.1) {
    altitudeFactor = 0;
  } else if (hCb < 1.5) {
    altitudeFactor = 0.32 + (hCb / 1.5) * 0.2;
  } else if (hCb < 3.0) {
    altitudeFactor = 0.52 + ((hCb - 1.5) / 1.5) * 0.32;
  } else if (hCb < 5.0) {
    altitudeFactor = 0.84 + ((hCb - 3.0) / 2.0) * 0.25;
  } else if (hCb <= 6.0) {
    altitudeFactor = 1.09;
  } else {
    altitudeFactor = clamp(1.09 - (hCb - 6.0) * 0.045, 0.9, 1.09);
  }

  const computeVividness = (signals: number[]): number => {
    if (canvasFactor <= 0 || altitudeFactor <= 0) {
      return 0;
    }
    let peakSignal = 0;
    let integrated = 0;
    let activeMinutes = 0;

    for (let i = 0; i < signals.length; i++) {
      const tMin = rawTwilightMinutes[i];
      if (tMin < 0) continue; // Pre-sunset golden hour does not count as twilight burn
      const sig = signals[i];
      const w = tMin === 0 ? 0.4 : 1.0;
      if (tMin >= 1 && sig > peakSignal) {
        peakSignal = sig;
      } else if (tMin === 0 && sig * 0.7 > peakSignal) {
        peakSignal = sig * 0.7;
      }
      integrated += sig * w;
      if (tMin >= 1 && sig >= 0.1) {
        activeMinutes++;
      }
    }

    const durationBoost = 0.86 + 0.18 * clamp(activeMinutes / 16, 0, 1.2);
    const rawScore =
      (0.72 * (peakSignal / 0.4) + 0.28 * (integrated / 6.6)) *
      altitudeFactor *
      canvasFactor *
      durationBoost *
      lowOcclusionFactor *
      precipFactor;

    return round3(clamp(rawScore, 0, 2.5));
  };

  const rawVividnessIndex = computeVividness(rawAreaSignals);
  const attRadiativeVividness = computeVividness(attAreaSignals);
  // Ensure physical consistency: AOD never increases vividness above clean-sky raw vividness
  const vividnessIndex = round3(
    clamp(Math.min(rawVividnessIndex, attRadiativeVividness), 0, 2.5),
  );

  const tier = classifyVividnessTier(vividnessIndex);
  const probabilityPct = vividnessToProbability(vividnessIndex);
  const peakColorHex = peakPoint.hex;

  // Build 12 evenly spaced color stops across the primary twilight progression (-2 to +24 min)
  const stripStartIdx = 3; // twilightMin = -2
  const stripEndIdx = 29; // twilightMin = +24
  const colorStripHex: string[] = [];
  for (let i = 0; i < 12; i++) {
    const idx = Math.round(
      stripStartIdx + (i / 11) * (stripEndIdx - stripStartIdx),
    );
    colorStripHex.push(timeline[clamp(idx, 0, timeline.length - 1)].hex);
  }

  return {
    timeline,
    peakPoint,
    rawVividnessIndex,
    vividnessIndex,
    probabilityPct,
    tier,
    peakColorHex,
    colorStripHex,
    cloudSummary,
  };
}
