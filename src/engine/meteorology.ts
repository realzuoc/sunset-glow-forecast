import { maxPenetrationDistanceKm } from './astronomy.ts';
import type { RayCloudSummary } from './raytracer.ts';
import type {
  AerosolProfile,
  AtmosphericColumn,
  CloudAnalysis,
  CloudGenusCode,
  GlowTimelinePoint,
  OpticalPhenomenon,
  PressureSample,
  ShootBrief,
  SolarEventGeometry,
  UncertaintyLevel,
  UncertaintyReport,
  VividnessTier,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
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

function shiftClockLabel(clockLabel: string, deltaMin: number): string {
  const [hStr, mStr] = clockLabel.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) {
    return clockLabel;
  }
  const total = (((h * 60 + m + deltaMin) % 1440) + 1440) % 1440;
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

/**
 * Classify WMO cloud genus, phase, and vertical geometry strictly following SunsetBot Ch. 2.1
 * (cloud base altitude, thickness, glaciation thresholds at -20°C and -38°C, and CAPE/precip for Cb).
 */
export function classifyClouds(
  columns: AtmosphericColumn[],
  aerosol: AerosolProfile,
  raySummary: RayCloudSummary,
): CloudAnalysis {
  const localCol = findLocalColumn(columns);
  const base = raySummary.cloudBaseKm;
  const top = raySummary.cloudTopKm;
  const thickness = Math.max(0, top - base);
  const tBase = raySummary.cloudBaseTempC;
  const tTop = raySummary.cloudTopTempC;
  const cov = raySummary.localCloudCoverPct;
  const cape = Number.isFinite(localCol.cape) ? localCol.cape : 0;
  const precip = Number.isFinite(localCol.precipMm) ? localCol.precipMm : 0;

  const equivalentCloudBaseKm =
    base > 0 ? Math.max(0, base - aerosol.equivalentSurfaceHeightKm) : 0;
  const maxPenetrationKm = maxPenetrationDistanceKm(equivalentCloudBaseKm);

  const isClear =
    cov < 12 &&
    raySummary.highCloudPct < 15 &&
    raySummary.midCloudPct < 15 &&
    raySummary.lowCloudPct < 15;

  if (isClear) {
    return {
      primaryGenus: 'Clear',
      secondaryGenera: [],
      cloudBaseKm: 0,
      cloudTopKm: 0,
      equivalentCloudBaseKm: 0,
      maxPenetrationKm: 0,
      cloudEdgeDistanceKm: null,
      cloudEdgeElevationDeg: null,
      localCloudCoverPct: round1(cov),
      blockingCloudPct: round1(raySummary.blockingCloudPct),
      highCloudPct: round1(raySummary.highCloudPct),
      midCloudPct: round1(raySummary.midCloudPct),
      lowCloudPct: round1(raySummary.lowCloudPct),
      phase: 'clear',
      cloudBaseTempC: null,
      cloudTopTempC: null,
    };
  }

  // Determine cloud thermodynamic phase (-20°C ice dominance, -38°C homogeneous glaciation)
  let phase: 'ice' | 'mixed' | 'liquid';
  if (
    (tBase !== null && tBase < -20) ||
    (tTop !== null && tTop <= -38 && base >= 6.0)
  ) {
    phase = 'ice';
  } else if (
    (tTop !== null && tTop <= -10) ||
    (tBase !== null && tBase <= 0)
  ) {
    phase = 'mixed';
  } else {
    phase = 'liquid';
  }

  let primaryGenus: CloudGenusCode;
  const isDeepConvection =
    (cape >= 600 && thickness >= 4.0 && base <= 3.5 && top >= 7.5) ||
    (precip >= 2.5 && thickness >= 4.5 && top >= 7.0) ||
    (cape >= 1000 && precip >= 0.5 && top >= 6.5);

  if (isDeepConvection) {
    primaryGenus = 'Cb';
  } else if (tBase !== null && tBase < -38) {
    // Below -38°C homogeneous glaciation threshold: pure ice cirrus / cirrostratus
    primaryGenus = cov >= 85 && thickness >= 2.5 && base < 8.5 ? 'Cs' : 'Ci';
  } else if (base >= 6.0) {
    if (cov >= 75 && thickness >= 1.8) {
      primaryGenus = 'Cs';
    } else if (base >= 6.8 || (tBase !== null && tBase < -20)) {
      primaryGenus = 'Ci';
    } else {
      primaryGenus =
        (thickness >= 1.8 && cov >= 55) || (cov >= 75 && thickness >= 1.2)
          ? 'As'
          : 'Ac';
    }
  } else if (base >= 2.0) {
    // Mid-tropospheric clouds (2..6 km): thick stratiform sheet = As, broken/thin = Ac
    if ((thickness >= 1.8 && cov >= 55) || (cov >= 75 && thickness >= 1.2)) {
      primaryGenus = 'As';
    } else {
      primaryGenus = 'Ac';
    }
  } else {
    // Low clouds (< 2.0 km): < 500m stratus/fog = St, convective = Cu, layered = Sc
    if (base < 0.55 || (base < 0.8 && cov >= 75 && cape < 200)) {
      primaryGenus = 'St';
    } else if (cape >= 250 && cov < 70 && thickness >= 0.8) {
      primaryGenus = 'Cu';
    } else {
      primaryGenus = 'Sc';
    }
  }

  const secondarySet = new Set<CloudGenusCode>();
  if (primaryGenus === 'Cb') {
    if (raySummary.highCloudPct >= 30) secondarySet.add('Ci');
  }
  if (raySummary.highCloudPct >= 25) {
    secondarySet.add(raySummary.highCloudPct >= 75 ? 'Cs' : 'Ci');
  }
  if (raySummary.midCloudPct >= 25) {
    secondarySet.add(raySummary.midCloudPct >= 70 ? 'As' : 'Ac');
  }
  if (raySummary.lowCloudPct >= 25) {
    secondarySet.add(cape >= 250 && raySummary.lowCloudPct < 65 ? 'Cu' : 'Sc');
  }
  secondarySet.delete(primaryGenus);

  return {
    primaryGenus,
    secondaryGenera: Array.from(secondarySet).slice(0, 2),
    cloudBaseKm: round1(base),
    cloudTopKm: round1(top),
    equivalentCloudBaseKm: round1(equivalentCloudBaseKm),
    maxPenetrationKm: round1(maxPenetrationKm),
    cloudEdgeDistanceKm: raySummary.cloudEdgeDistanceKm,
    cloudEdgeElevationDeg:
      raySummary.cloudEdgeElevationDeg !== null
        ? round1(raySummary.cloudEdgeElevationDeg)
        : null,
    localCloudCoverPct: round1(cov),
    blockingCloudPct: round1(raySummary.blockingCloudPct),
    highCloudPct: round1(raySummary.highCloudPct),
    midCloudPct: round1(raySummary.midCloudPct),
    lowCloudPct: round1(raySummary.lowCloudPct),
    phase,
    cloudBaseTempC: tBase !== null ? round1(tBase) : null,
    cloudTopTempC: tTop !== null ? round1(tTop) : null,
  };
}

/**
 * Predict rare atmospheric optical phenomena (sun pillars, ice halos, crepuscular rays,
 * mammatus clouds, iridescence, virga/twilight rainbows) from cloud thermodynamics and aerosol load.
 */
export function predictOpticalPhenomena(
  columns: AtmosphericColumn[],
  clouds: CloudAnalysis,
  aerosol: AerosolProfile,
): OpticalPhenomenon[] {
  const results: OpticalPhenomenon[] = [];
  if (clouds.primaryGenus === 'Clear') {
    return results;
  }

  const localCol = findLocalColumn(columns);
  const allGenera = [clouds.primaryGenus, ...clouds.secondaryGenera];
  const thickness = Math.max(0, clouds.cloudTopKm - clouds.cloudBaseKm);
  const tBase = clouds.cloudBaseTempC;
  const tTop = clouds.cloudTopTempC;

  // Sub-cloud humidity and lapse rate for mammatus & virga checks
  const terrainKm = Math.max(0, localCol.elevationM / 1000);
  const subCloudLevels = localCol.levels.filter(
    (lv) => lv.altitudeKm > terrainKm && lv.altitudeKm < clouds.cloudBaseKm - 0.3,
  );
  const subCloudRh =
    subCloudLevels.length > 0
      ? subCloudLevels.reduce((sum, lv) => sum + lv.rh, 0) / subCloudLevels.length
      : localCol.rh2m;
  const subCloudLapseCPerKm =
    tBase !== null && clouds.cloudBaseKm > terrainKm + 0.8
      ? (tBase - localCol.temp2m) / (clouds.cloudBaseKm - terrainKm)
      : -5.0;

  // 1. Sun Pillar (日柱): plate ice crystal zone, cloud base -10°C..-25°C, top > -40°C
  const primaryPillarMatch =
    tBase !== null &&
    tBase <= -10 &&
    tBase >= -25 &&
    (tTop === null || tTop > -40) &&
    clouds.localCloudCoverPct >= 20;

  const levelPillarMatch = localCol.levels.some(
    (lv) =>
      lv.cloudCover >= 30 &&
      lv.tempC <= -10 &&
      lv.tempC >= -25 &&
      (tTop === null || tTop > -40),
  );

  if (primaryPillarMatch || levelPillarMatch) {
    const likelihood =
      tBase !== null &&
      tBase <= -12 &&
      tBase >= -22 &&
      clouds.localCloudCoverPct >= 40 &&
      aerosol.localAod550 < 0.5
        ? 'high'
        : 'moderate';
    results.push({
      id: 'sun_pillar',
      likelihood,
      reasonEn: `Cloud base in plate-crystal zone (${tBase !== null ? `${tBase}°C` : '-10 to -25°C'}) with top warmer than -40°C favors specular sun pillars.`,
      reasonZh: `云底温度处于片状冰晶区（${tBase !== null ? `${tBase}°C` : '-10 至 -25°C'}）且云顶高于 -40°C，利于形成日柱。`,
    });
  }

  // 2. Ice Halo / Sundog (冰晶晕 / 幻日): Ci/Cs ice layer < -20°C
  const hasCirrusFamily = allGenera.includes('Ci') || allGenera.includes('Cs');
  const coldIceLayer =
    clouds.phase === 'ice' ||
    (tBase !== null && tBase < -20) ||
    (tTop !== null && tTop < -25);
  if (hasCirrusFamily && coldIceLayer && clouds.highCloudPct >= 25) {
    const likelihood =
      clouds.highCloudPct >= 45 && aerosol.localAod550 < 0.4 ? 'high' : 'moderate';
    results.push({
      id: 'ice_halo',
      likelihood,
      reasonEn: `High ice-phase ${clouds.primaryGenus === 'Cs' ? 'cirrostratus' : 'cirrus'} layer below -20°C supports 22° halo and sundog refraction.`,
      reasonZh: `高层冰晶卷云/卷层云（<-20°C）具备形成 22° 冰晶晕或幻日的折射条件。`,
    });
  }

  // 3. Crepuscular Rays (耶稣光 / 丁达尔效应): broken Sc/Cu/Ac 25-75% + moderate AOD 0.15-0.55
  const hasBrokenRayGenus = allGenera.some(
    (g) => g === 'Sc' || g === 'Cu' || g === 'Ac',
  );
  if (
    hasBrokenRayGenus &&
    clouds.localCloudCoverPct >= 25 &&
    clouds.localCloudCoverPct <= 75 &&
    aerosol.localAod550 >= 0.15 &&
    aerosol.localAod550 <= 0.55
  ) {
    const likelihood =
      clouds.localCloudCoverPct >= 35 &&
      clouds.localCloudCoverPct <= 65 &&
      aerosol.localAod550 >= 0.2 &&
      aerosol.localAod550 <= 0.45
        ? 'high'
        : 'moderate';
    results.push({
      id: 'crepuscular_rays',
      likelihood,
      reasonEn: `Broken ${clouds.primaryGenus} gaps (${clouds.localCloudCoverPct}%) with moderate aerosol scattering (AOD ${aerosol.localAod550.toFixed(2)}) create distinct crepuscular shafts.`,
      reasonZh: `碎裂云隙（${clouds.localCloudCoverPct}%）配合适中气溶胶散射（AOD ${aerosol.localAod550.toFixed(2)}），易现丁达尔光束/耶稣光。`,
    });
  }

  // 4. Mammatus (乳状云): thick mid/high cloud over dry warm sub-cloud layer RH < 52%, lapse <= -5.8°C/km
  const thickMidHigh =
    clouds.cloudBaseKm >= 3.0 &&
    thickness >= 2.0 &&
    clouds.localCloudCoverPct >= 50;
  if (
    (thickMidHigh && subCloudRh < 52 && subCloudLapseCPerKm <= -5.8) ||
    (clouds.primaryGenus === 'Cb' && subCloudRh < 58 && subCloudLapseCPerKm <= -5.8)
  ) {
    const likelihood =
      subCloudRh < 42 && subCloudLapseCPerKm <= -6.8 ? 'high' : 'moderate';
    results.push({
      id: 'mammatus',
      likelihood,
      reasonEn: `Thick mid/high cloud base over dry sub-cloud air (RH ${Math.round(subCloudRh)}%, lapse ${subCloudLapseCPerKm.toFixed(1)}°C/km) promotes evaporative mammatus pouches.`,
      reasonZh: `厚实中高云下方存在干暖不稳定层（RH ${Math.round(subCloudRh)}%，递减率 ${subCloudLapseCPerKm.toFixed(1)}°C/km），利于蒸发下沉形成乳状云。`,
    });
  }

  // 5. Cloud Iridescence (虹彩云): thin supercooled Ac (0°C to -30°C)
  if (
    allGenera.includes('Ac') &&
    thickness <= 2.5 &&
    tBase !== null &&
    tBase <= 0 &&
    tBase >= -30 &&
    aerosol.localAod550 < 0.45
  ) {
    const likelihood =
      thickness <= 1.5 && tBase <= -5 && tBase >= -25 ? 'high' : 'moderate';
    results.push({
      id: 'iridescence',
      likelihood,
      reasonEn: `Thin supercooled altocumulus (${tBase}°C) with uniform droplet sizes favors pastel diffraction iridescence near the solar azimuth.`,
      reasonZh: `薄层过冷高积云（${tBase}°C）水滴粒径均匀，在太阳方位附近易衍射出虹彩云。`,
    });
  }

  // 6. Virga / Twilight Rainbow (幡状云 / 晚霞彩虹): precip/virga + clearing corridor
  const nearPrecipMax = Math.max(
    localCol.precipMm,
    ...columns
      .filter((c) => c.distanceKm >= -50 && c.distanceKm <= 100)
      .map((c) => c.precipMm),
  );
  if (nearPrecipMax >= 0.1 && clouds.blockingCloudPct < 40) {
    const likelihood =
      nearPrecipMax >= 0.4 && clouds.blockingCloudPct < 25 ? 'high' : 'moderate';
    results.push({
      id: 'virga_rainbow',
      likelihood,
      reasonEn: `Light precipitation/virga (${nearPrecipMax.toFixed(1)} mm) paired with an open sunward corridor (${Math.round(clouds.blockingCloudPct)}% block) supports crimson twilight rainbows or glowing virga.`,
      reasonZh: `弱降水/幡状云（${nearPrecipMax.toFixed(1)} mm）配合太阳方向晴空通道（遮挡 ${Math.round(clouds.blockingCloudPct)}%），有机会邂逅红虹或晚霞幡状云。`,
    });
  }

  return results;
}

/** Interpolate wind speed & direction at target altitude from a column's pressure levels. */
function windAtAltitude(
  col: AtmosphericColumn,
  targetAltKm: number,
): { speedMs: number; dirDeg: number } {
  const levels: PressureSample[] = [...col.levels].sort(
    (a, b) => a.altitudeKm - b.altitudeKm,
  );
  if (levels.length === 0) {
    return {
      speedMs: Number.isFinite(col.windSpeed10m) ? col.windSpeed10m : 0,
      dirDeg: Number.isFinite(col.windDir10m) ? col.windDir10m : 0,
    };
  }
  const alt = targetAltKm > 0.2 ? targetAltKm : 5.5;
  if (alt <= levels[0].altitudeKm) {
    return { speedMs: levels[0].windSpeedMs, dirDeg: levels[0].windDirDeg };
  }
  const top = levels[levels.length - 1];
  if (alt >= top.altitudeKm) {
    return { speedMs: top.windSpeedMs, dirDeg: top.windDirDeg };
  }

  for (let i = 0; i < levels.length - 1; i++) {
    const lo = levels[i];
    const hi = levels[i + 1];
    if (alt >= lo.altitudeKm && alt <= hi.altitudeKm) {
      const t =
        (alt - lo.altitudeKm) / Math.max(1e-6, hi.altitudeKm - lo.altitudeKm);
      // Vector interpolation for meteorological wind (u, v)
      const uLo = -lo.windSpeedMs * Math.sin(lo.windDirDeg * DEG_TO_RAD);
      const vLo = -lo.windSpeedMs * Math.cos(lo.windDirDeg * DEG_TO_RAD);
      const uHi = -hi.windSpeedMs * Math.sin(hi.windDirDeg * DEG_TO_RAD);
      const vHi = -hi.windSpeedMs * Math.cos(hi.windDirDeg * DEG_TO_RAD);
      const u = uLo + (uHi - uLo) * t;
      const v = vLo + (vHi - vLo) * t;
      const speedMs = Math.hypot(u, v);
      const dirDeg = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
      return { speedMs, dirDeg };
    }
  }

  return { speedMs: top.windSpeedMs, dirDeg: top.windDirDeg };
}

/**
 * Evaluate SunsetBot Ch. 4.1.1 4-factor forecast uncertainty:
 * 1. Saturation margin (min T - Td in cloud layer)
 * 2. Cloud boundary horizontal gradient (%/100km near cloud edge)
 * 3. Wind speed component along solar azimuth at cloud-base level (<15 / 15-30 / >30 m/s)
 * 4. Upstream blocking clutter (<20% / 20-50% / >50%)
 */
export function evaluateUncertainty(
  columns: AtmosphericColumn[],
  clouds: CloudAnalysis,
  geometry: SolarEventGeometry,
): UncertaintyReport {
  const localCol = findLocalColumn(columns);

  // Factor 1: Saturation margin (min T - Td in primary cloud layer)
  const bandMin = clouds.cloudBaseKm > 0 ? Math.max(0.1, clouds.cloudBaseKm - 1.0) : 3.0;
  const bandMax = clouds.cloudTopKm > 0 ? Math.min(14.0, clouds.cloudTopKm + 1.0) : 10.0;
  const cloudLevels = localCol.levels.filter(
    (lv) => lv.altitudeKm >= bandMin && lv.altitudeKm <= bandMax,
  );
  const sampleLevels = cloudLevels.length > 0 ? cloudLevels : localCol.levels;

  let minSpreadC = Number.POSITIVE_INFINITY;
  for (const lv of sampleLevels) {
    const spread = Math.max(0, lv.tempC - lv.dewPointC);
    if (spread < minSpreadC) {
      minSpreadC = spread;
    }
  }
  if (!Number.isFinite(minSpreadC)) {
    minSpreadC = Math.max(0, localCol.temp2m - localCol.dewPoint2m);
  }
  const satVal = round1(minSpreadC);
  const satLevel: UncertaintyLevel =
    satVal < 1.5 ? 'low' : satVal <= 4.0 ? 'moderate' : 'high';
  const satRisk =
    satVal < 1.5
      ? (satVal / 1.5) * 30
      : satVal <= 4.0
        ? 34 + ((satVal - 1.5) / 2.5) * 32
        : clamp(68 + ((satVal - 4.0) / 6.0) * 32, 68, 100);

  // Factor 2: Horizontal cloud/RH boundary gradient per 100 km near cloud edge
  const sortedCols = [...columns].sort((a, b) => a.distanceKm - b.distanceKm);
  const bandMetric = (col: AtmosphericColumn): { cf: number; rh: number } => {
    const inBand = col.levels.filter(
      (lv) => lv.altitudeKm >= bandMin && lv.altitudeKm <= bandMax,
    );
    if (inBand.length === 0) {
      return { cf: col.cloudTotal, rh: col.rh2m };
    }
    const maxCf = Math.max(...inBand.map((lv) => lv.cloudCover));
    const maxRh = Math.max(...inBand.map((lv) => lv.rh));
    return {
      cf: maxCf > 0 ? maxCf : Math.max(col.cloudMid, col.cloudHigh),
      rh: maxRh,
    };
  };

  let maxGradientPer100 = 0;
  const edgeTarget = clouds.cloudEdgeDistanceKm;
  for (let i = 0; i < sortedCols.length - 1; i++) {
    const c0 = sortedCols[i];
    if (c0.distanceKm < 0 || c0.distanceKm > 550) continue;
    // Prefer 100 km spans (i to i+2 when 50 km spaced) for realistic synoptic edge gradient
    const j = i + 2 < sortedCols.length ? i + 2 : i + 1;
    const c1 = sortedCols[j];
    const spanKm = c1.distanceKm - c0.distanceKm;
    if (spanKm <= 0) continue;

    // If cloud edge is known, focus within ±150 km of the edge
    const midDist = (c0.distanceKm + c1.distanceKm) / 2;
    if (edgeTarget !== null && Math.abs(midDist - edgeTarget) > 150) {
      continue;
    }

    const m0 = bandMetric(c0);
    const m1 = bandMetric(c1);
    const gradCf = (Math.abs(m0.cf - m1.cf) / spanKm) * 100;
    const gradRh = (Math.abs(m0.rh - m1.rh) / spanKm) * 100;
    const g = Math.max(gradCf, gradRh);
    if (g > maxGradientPer100) {
      maxGradientPer100 = g;
    }
  }
  const gradVal = round1(maxGradientPer100);
  const gradLevel: UncertaintyLevel =
    gradVal > 35 ? 'low' : gradVal >= 15 ? 'moderate' : 'high';
  const gradRisk =
    gradVal > 35
      ? clamp(30 - ((gradVal - 35) / 50) * 25, 5, 30)
      : gradVal >= 15
        ? 34 + ((35 - gradVal) / 20) * 32
        : clamp(68 + ((15 - gradVal) / 15) * 32, 68, 100);

  // Factor 3: Wind vector component along solar azimuth at cloud-base level
  const cloudWind = windAtAltitude(localCol, clouds.cloudBaseKm);
  const azimuthWindSpeedMs = Math.abs(
    cloudWind.speedMs *
      Math.cos((cloudWind.dirDeg - geometry.azimuthDeg) * DEG_TO_RAD),
  );
  const windVal = round1(azimuthWindSpeedMs);
  const windLevel: UncertaintyLevel =
    windVal < 15 ? 'low' : windVal <= 30 ? 'moderate' : 'high';
  const windRisk =
    windVal < 15
      ? (windVal / 15) * 30
      : windVal <= 30
        ? 34 + ((windVal - 15) / 15) * 32
        : clamp(68 + ((windVal - 30) / 20) * 32, 68, 100);

  // Factor 4: Low/mid upstream blocking clutter
  const blockVal = round1(clouds.blockingCloudPct);
  const blockLevel: UncertaintyLevel =
    blockVal < 20 ? 'low' : blockVal <= 50 ? 'moderate' : 'high';
  const blockRisk =
    blockVal < 20
      ? (blockVal / 20) * 30
      : blockVal <= 50
        ? 34 + ((blockVal - 20) / 30) * 32
        : clamp(68 + ((blockVal - 50) / 50) * 32, 68, 100);

  const score = Math.round(
    clamp(
      0.2 * satRisk + 0.2 * gradRisk + 0.3 * windRisk + 0.3 * blockRisk,
      0,
      100,
    ),
  );

  const highCount = [satLevel, gradLevel, windLevel, blockLevel].filter(
    (l) => l === 'high',
  ).length;
  const overall: UncertaintyLevel =
    highCount >= 2 || score > 65 ? 'high' : score >= 35 ? 'moderate' : 'low';

  return {
    overall,
    score,
    factors: {
      saturationMargin: {
        level: satLevel,
        valueC: satVal,
        detailEn:
          satLevel === 'low'
            ? `Tight T−Td spread (${satVal}°C) indicates a solidly saturated, persistent cloud layer.`
            : satLevel === 'moderate'
              ? `Moderate T−Td spread (${satVal}°C); cloud deck could thin slightly before twilight.`
              : `Wide T−Td spread (${satVal}°C); cloud persistence is highly sensitive to model moisture errors.`,
        detailZh:
          satLevel === 'low'
            ? `温度露点差较小（${satVal}°C），云层饱和稳定，预报可信度高。`
            : satLevel === 'moderate'
              ? `温度露点差中等（${satVal}°C），临近黄昏云层可能略有消散或变薄。`
              : `温度露点差偏大（${satVal}°C），云层维持与否对模式湿度误差高度敏感。`,
      },
      boundaryGradient: {
        level: gradLevel,
        gradientPctPer100km: gradVal,
        detailEn:
          gradLevel === 'low'
            ? `Sharp cloud edge (${gradVal}%/100km) makes clearing geometry cleanly defined.`
            : gradLevel === 'moderate'
              ? `Gradual cloud transition (${gradVal}%/100km) adds moderate timing uncertainty.`
              : `Diffuse cloud boundary (${gradVal}%/100km) makes the exact ray-entry window uncertain.`,
        detailZh:
          gradLevel === 'low'
            ? `云边界梯度陡峭（${gradVal}%/100km），晴空通道位置清晰明确。`
            : gradLevel === 'moderate'
              ? `云边界过渡较缓（${gradVal}%/100km），起烧时间存在一定不确定性。`
              : `云边界弥散平缓（${gradVal}%/100km），光线切入窗口较难精准锁定。`,
      },
      azimuthWind: {
        level: windLevel,
        speedMs: windVal,
        detailEn:
          windLevel === 'low'
            ? `Gentle along-ray wind (${windVal} m/s) keeps cloud-edge timing steady.`
            : windLevel === 'moderate'
              ? `Brisk along-ray wind (${windVal} m/s) can shift the cloud edge ±50–100 km per hour.`
              : `Strong jet wind along solar azimuth (${windVal} m/s) creates high timing sensitivity.`,
        detailZh:
          windLevel === 'low'
            ? `沿光线方向风速平缓（${windVal} m/s），云边缘位移缓慢，时间误差小。`
            : windLevel === 'moderate'
              ? `沿光线方向风速较快（${windVal} m/s），云边缘每小时可移动 50–100 km。`
              : `沿光线方向存在强高空风（${windVal} m/s），火烧云起止时间高度敏感。`,
      },
      blockingClutter: {
        level: blockLevel,
        blockingPct: blockVal,
        detailEn:
          blockLevel === 'low'
            ? `Clean upstream ray corridor (${blockVal}% clutter) with minimal blocking risk.`
            : blockLevel === 'moderate'
              ? `Patchy upstream clouds (${blockVal}%) may partially intercept low-angle beams.`
              : `Heavy upstream cloud clutter (${blockVal}%) carries high risk of cutting off the glow.`,
        detailZh:
          blockLevel === 'low'
            ? `上游光线通道通透（遮挡 ${blockVal}%），远端遮挡风险低。`
            : blockLevel === 'moderate'
              ? `上游存在零散杂云（遮挡 ${blockVal}%），可能部分削弱低仰角光线。`
              : `上游杂云偏厚（遮挡 ${blockVal}%），存在较高遮挡熄火风险。`,
      },
    },
  };
}

const TIER_VERDICT_EN: Record<VividnessTier, string> = {
  none: 'Clear or fully blocked sky — no visible twilight glow expected.',
  faint: 'Trace horizon blush only; weak contrast for photography.',
  small: 'Subtle localized glow near the horizon; modest color depth.',
  small_mod: 'Pleasant pastel-to-amber glow across part of the sky.',
  moderate: 'Solid twilight color display worth stepping out for.',
  mod_big: 'Vibrant orange-crimson burn spreading toward mid-sky.',
  imperfect_big: 'Strong fire-cloud burst with partial haze or edge imperfections.',
  typical_big: 'Classic full-sky fire-cloud burn — prime photography conditions!',
  premium_big: 'Exceptional multi-stage gold-to-crimson sky blaze — top priority shoot!',
  century: 'Rare century-class all-sky inferno — drop everything and get to a wide vantage!',
};

const TIER_VERDICT_ZH: Record<VividnessTier, string> = {
  none: '晴空无云或全线厚云遮挡，预计无明显火烧云。',
  faint: '仅地平线附近微弱泛红（微微烧），出片反差偏弱。',
  small: '局部地平线小烧，色彩层次较浅，适合随手记录。',
  small_mod: '小烧到中等烧，天际呈现柔和橙粉过渡。',
  moderate: '中等火烧云，色彩明确且有一定仰角，值得外出守候。',
  mod_big: '中等烧到大烧，热烈橙红向中空铺展，颇具观赏性。',
  imperfect_big: '不完美大烧，具备强色彩爆发但可能受局部雾霾或杂云制约。',
  typical_big: '典型大烧！云底高度与晴空通道匹配极佳，强烈建议提前机位守候。',
  premium_big: '优质大烧！金橙到赤红多阶段漫天燃烧，绝佳大片窗口！',
  century: '世纪大烧级别！罕见全天通透烈焰火烧云，务必选择开阔制高点拍摄！',
};

/**
 * Generate a concise, actionable bilingual EN/ZH field-photography shoot brief.
 */
export function buildShootBrief(
  geometry: SolarEventGeometry,
  vividnessIndex: number,
  tier: VividnessTier,
  timeline: GlowTimelinePoint[],
  peakPoint: GlowTimelinePoint,
  clouds: CloudAnalysis,
  aerosol: AerosolProfile,
): ShootBrief {
  let activePoints = timeline.filter(
    (pt) =>
      pt.brightnessClass === 'bright' || pt.brightnessClass === 'smoldering',
  );
  if (activePoints.length === 0) {
    activePoints = timeline.filter((pt) => pt.brightnessClass === 'dim');
  }

  // Chronological sorting: for sunset twilightMin rises with clock time; for sunrise signedOffsetMin is negative (-35..-1)
  const chronological = [...activePoints].sort(
    (a, b) => a.signedOffsetMin - b.signedOffsetMin,
  );

  const hasGlow = chronological.length > 0 && vividnessIndex >= 0.05;
  const windowStartClock = hasGlow
    ? chronological[0].clockLabel
    : geometry.kind === 'sunset'
      ? geometry.localTimeStr
      : geometry.blueHourStartStr;
  const windowEndClock = hasGlow
    ? chronological[chronological.length - 1].clockLabel
    : geometry.kind === 'sunset'
      ? geometry.blueHourEndStr
      : geometry.localTimeStr;
  const durationMin = hasGlow ? chronological.length : 0;

  // Recommend arriving 20 min before the active glow window starts
  const recommendedArrivalClock = shiftClockLabel(windowStartClock, -20);

  const cloudNoteEn =
    clouds.primaryGenus === 'Clear'
      ? 'Clear sky.'
      : `${clouds.primaryGenus} base ${clouds.cloudBaseKm} km (${clouds.localCloudCoverPct}% cover).`;
  const cloudNoteZh =
    clouds.primaryGenus === 'Clear'
      ? '晴空无云。'
      : `${clouds.primaryGenus} 云底 ${clouds.cloudBaseKm} km（云量 ${clouds.localCloudCoverPct}%）。`;

  const verdictEn = `${TIER_VERDICT_EN[tier]} ${cloudNoteEn}`;
  const verdictZh = `${TIER_VERDICT_ZH[tier]}${cloudNoteZh}`;

  let cameraTipEn: string;
  let cameraTipZh: string;
  if (vividnessIndex >= 1.0) {
    cameraTipEn =
      'Use 16–24mm wide angle toward ' +
      geometry.compassDir +
      ', lock WB 5200–5600K, expose -0.7 EV in RAW to hold fiery highlights, and bracket into late crimson twilight.';
    cameraTipZh = `建议使用 16–24mm 广角朝向 ${geometry.compassDir}，白平衡锁定 5200–5600K，RAW 格式欠曝 -0.7 EV 保留高光层次，持续拍摄至深红晚霞阶段。`;
  } else if (aerosol.grade === 'hazy' || aerosol.grade === 'severe') {
    cameraTipEn = `Elevated haze (AOD ${aerosol.localAod550.toFixed(2)}) softens horizon glow; use 50–135mm telephoto to isolate the brightest upper clouds and gently boost dehaze in post.`;
    cameraTipZh = `气溶胶偏高（AOD ${aerosol.localAod550.toFixed(2)}）削弱地平线色彩，建议 50–135mm 中长焦抓取高空最亮云带，后期适度去霾。`;
  } else if (vividnessIndex >= 0.2) {
    cameraTipEn = `Frame ${geometry.compassDir} horizon with 24–70mm + foreground silhouette; tripod at ISO 100–400, WB 5500K to preserve natural amber-rose tones.`;
    cameraTipZh = `24–70mm 朝向 ${geometry.compassDir} 结合地景剪影构图，三脚架 ISO 100–400、白平衡 5500K 还原自然橙粉色调。`;
  } else {
    cameraTipEn =
      'Low glow potential — focus on blue-hour cityscapes, reflections, or minimalist twilight silhouettes rather than sky color.';
    cameraTipZh =
      '火烧云概率偏低，建议转向蓝调时刻城市灯光、水面反射或极简剪影题材。';
  }

  return {
    recommendedArrivalClock,
    peakClock: peakPoint.clockLabel,
    windowStartClock,
    windowEndClock,
    durationMin,
    bearingDeg: Math.round(geometry.azimuthDeg),
    compassDir: geometry.compassDir,
    verdictEn,
    verdictZh,
    cameraTipEn,
    cameraTipZh,
  };
}
