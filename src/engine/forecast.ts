import { analyzeAerosolProfile } from './aerosol.ts';
import {
  buildShootBrief,
  classifyClouds,
  evaluateUncertainty,
  predictOpticalPhenomena,
} from './meteorology.ts';
import { buildCrossSectionGrid, traceSunsetGlow } from './raytracer.ts';
import type {
  AtmosphericColumn,
  EventForecast,
  SolarEventGeometry,
  WeatherModel,
} from './types.ts';

/**
 * Run the complete SunsetBot 4-chapter physical prediction pipeline for a single sunrise or sunset event:
 * 1. CAMS 550nm aerosol vertical extinction & optical equivalent surface height h_x
 * 2. 2D atmospheric cross-section grid (RH, clouds, temperature, aerosol extinction)
 * 3. Parabolic Earth-curvature 3-band spectral ray tracing & SunsetBot Vividness calibration
 * 4. WMO cloud genus classification, optical phenomena, 4-factor uncertainty & photographer shoot brief
 */
export function buildEventForecast(
  model: WeatherModel,
  geometry: SolarEventGeometry,
  columns: AtmosphericColumn[],
  utcOffsetSeconds: number,
): EventForecast {
  const aerosol = analyzeAerosolProfile(columns, geometry.kind);
  const crossSection = buildCrossSectionGrid(columns, aerosol);
  const trace = traceSunsetGlow(
    geometry,
    crossSection,
    columns,
    aerosol,
    utcOffsetSeconds,
  );
  const clouds = classifyClouds(columns, aerosol, trace.cloudSummary);
  const phenomena = predictOpticalPhenomena(columns, clouds, aerosol);
  const uncertainty = evaluateUncertainty(columns, clouds, geometry);
  const shootBrief = buildShootBrief(
    geometry,
    trace.vividnessIndex,
    trace.tier,
    trace.timeline,
    trace.peakPoint,
    clouds,
    aerosol,
  );

  return {
    id: `day${geometry.dayIndex}_${geometry.kind}`,
    model,
    geometry,
    vividnessIndex: trace.vividnessIndex,
    rawVividnessIndex: trace.rawVividnessIndex,
    probabilityPct: trace.probabilityPct,
    tier: trace.tier,
    peakColorHex: trace.peakColorHex,
    colorStripHex: trace.colorStripHex,
    aerosol,
    clouds,
    timeline: trace.timeline,
    peakPoint: trace.peakPoint,
    crossSection,
    columns,
    phenomena,
    uncertainty,
    shootBrief,
  };
}
