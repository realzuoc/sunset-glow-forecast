export type Locale = 'en' | 'zh';
export type WeatherModel = 'gfs' | 'ecmwf';
export type EventKind = 'sunrise' | 'sunset';

export const EARTH_RADIUS_KM = 6371.393;

export const PRESSURE_LEVELS = [
  1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150,
] as const;

export type PressureLevelHpa = (typeof PRESSURE_LEVELS)[number];

/** Standard pressure-to-altitude mapping from SunsetBot Tutorial Table 1.1 & Appendix (km) */
export const STANDARD_PRESSURE_ALTITUDE_KM: Record<PressureLevelHpa, number> = {
  1000: 0.11,
  925: 0.76,
  850: 1.46,
  700: 3.01,
  600: 4.21,
  500: 5.57,
  400: 7.19,
  300: 9.16,
  250: 10.36,
  200: 11.78,
  150: 13.61,
};

/** 16 sample distances along solar azimuth ray path (km): negative = behind observer, positive = toward sun */
export const RAY_SAMPLE_DISTANCES_KM = [
  -100, -50, 0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650,
] as const;

export interface LocationPoint {
  slug?: string;
  name: string;
  nameZh?: string;
  nameJa?: string;
  region?: string;
  admin?: string;
  country?: string;
  aliases?: string[];
  lat: number;
  lon: number;
  elevationM?: number;
  timezone?: string;
  isPreloaded?: boolean;
}

export interface PressureSample {
  pressureHpa: PressureLevelHpa;
  altitudeKm: number;
  tempC: number;
  dewPointC: number;
  rh: number; // 0..100
  cloudCover: number; // 0..100
  windSpeedMs: number;
  windDirDeg: number;
}

export interface AtmosphericColumn {
  distanceKm: number;
  lat: number;
  lon: number;
  elevationM: number;
  temp2m: number;
  rh2m: number;
  dewPoint2m: number;
  cloudTotal: number;
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  visibilityM: number;
  precipMm: number;
  cape: number;
  pblHeightM: number;
  windSpeed10m: number; // m/s
  windDir10m: number; // deg
  aod550: number;
  dustUgM3: number;
  pm25UgM3: number;
  pm10UgM3: number;
  levels: PressureSample[];
}

export interface SolarEventGeometry {
  dateISO: string; // YYYY-MM-DD in location local time
  dayIndex: 0 | 1 | 2 | 3; // Day 3 is reserved for rollover before the next update.
  kind: EventKind;
  eventTimestampMs: number; // UTC ms of sunset or sunrise
  localTimeStr: string; // HH:mm in location timezone
  goldenHourStartStr: string;
  goldenHourEndStr: string;
  blueHourStartStr: string;
  blueHourEndStr: string;
  azimuthDeg: number; // 0=N, 90=E, 180=S, 270=W
  compassDir: string;
  linearSpeedKmMin: number; // v = -R d(phi)/dt, positive magnitude in km/min
  declinationDeg: number;
}

export type AodGrade =
  | 'crystal'
  | 'very_clear'
  | 'clear'
  | 'moderate'
  | 'hazy'
  | 'severe';

export interface AerosolVerticalPoint {
  altitudeKm: number;
  extinctionKm: number; // 550nm extinction beta(h) in km^-1
  cumulativeAodUp: number; // AOD remaining above altitude h
}

export interface AerosolBand {
  minKm: number;
  maxKm: number;
  aod: number;
}

export interface AerosolProfile {
  localAod550: number;
  rayPathMeanAod550: number;
  scaleHeightKm: number; // h_a in [0.5, 4.0] km
  surfaceExtinctionKm: number; // beta_0 at 550nm in km^-1
  equivalentSurfaceHeightKm: number; // h_x where beta(h_x) = 0.02 km^-1
  hygroscopicFactor: number;
  hazePenaltyPct: number; // 0..100% reduction due to aerosol + humidity
  grade: AodGrade;
  verticalCurve: AerosolVerticalPoint[];
  bandAod: AerosolBand[];
}

export type BrightnessClass = 'bright' | 'smoldering' | 'dim' | 'invisible';

export interface GlowTimelinePoint {
  /** Minutes into twilight: for sunset = min AFTER sunset; for sunrise = min BEFORE sunrise. Range [-5, 35] */
  twilightMin: number;
  /** Signed offset from horizon event: +min after sunset, -min before sunrise */
  signedOffsetMin: number;
  clockLabel: string; // HH:mm in location timezone
  solarElevationDeg: number;
  rawLuminance: number; // 0..100 normalized
  attenuatedLuminance: number; // 0..100 after AOD + cloud blocking
  transmittance550: number; // 0..1 physical 550nm path transmission
  rgb: [number, number, number];
  hex: string;
  illuminatedMinKm: number | null;
  illuminatedMaxKm: number | null;
  rayVertexKm: number; // l_0 = v * t
  brightnessClass: BrightnessClass;
}

export type CloudGenusCode =
  | 'As'
  | 'Cs'
  | 'Ac'
  | 'Ci'
  | 'Sc'
  | 'Cu'
  | 'Cb'
  | 'St'
  | 'Clear';

export interface CloudAnalysis {
  primaryGenus: CloudGenusCode;
  secondaryGenera: CloudGenusCode[];
  cloudBaseKm: number;
  cloudTopKm: number;
  equivalentCloudBaseKm: number; // max(0, h_CB - h_x)
  maxPenetrationKm: number; // 2 * sqrt(2 * R * h_CB_eq)
  cloudEdgeDistanceKm: number | null; // distance along azimuth where cloud opens
  cloudEdgeElevationDeg: number | null;
  localCloudCoverPct: number;
  blockingCloudPct: number;
  highCloudPct: number;
  midCloudPct: number;
  lowCloudPct: number;
  phase: 'ice' | 'mixed' | 'liquid' | 'clear';
  cloudBaseTempC: number | null;
  cloudTopTempC: number | null;
}

export type OpticalPhenomenonId =
  | 'sun_pillar'
  | 'ice_halo'
  | 'crepuscular_rays'
  | 'mammatus'
  | 'iridescence'
  | 'virga_rainbow';

export interface OpticalPhenomenon {
  id: OpticalPhenomenonId;
  likelihood: 'high' | 'moderate';
  reasonEn: string;
  reasonZh: string;
}

export type UncertaintyLevel = 'low' | 'moderate' | 'high';

export interface UncertaintyReport {
  overall: UncertaintyLevel;
  score: number; // 0..100 (higher = more uncertain)
  factors: {
    saturationMargin: {
      level: UncertaintyLevel;
      valueC: number;
      detailEn: string;
      detailZh: string;
    };
    boundaryGradient: {
      level: UncertaintyLevel;
      gradientPctPer100km: number;
      detailEn: string;
      detailZh: string;
    };
    azimuthWind: {
      level: UncertaintyLevel;
      speedMs: number;
      detailEn: string;
      detailZh: string;
    };
    blockingClutter: {
      level: UncertaintyLevel;
      blockingPct: number;
      detailEn: string;
      detailZh: string;
    };
  };
}

/** SunsetBot 9-tier Vividness scale (0.001 to 2.50) plus 'none' */
export type VividnessTier =
  | 'none'
  | 'faint'
  | 'small'
  | 'small_mod'
  | 'moderate'
  | 'mod_big'
  | 'imperfect_big'
  | 'typical_big'
  | 'premium_big'
  | 'century';

export interface CrossSectionGrid {
  distancesKm: number[]; // length 16 (-100..650 km)
  altitudesKm: number[]; // uniform 0..18 km (e.g. 37 levels at 0.5 km step)
  rhGrid: number[][]; // [altIdx][distIdx] 0..100
  cloudGrid: number[][]; // [altIdx][distIdx] 0..100
  tempGrid: number[][]; // [altIdx][distIdx] °C
  extinctionGrid: number[][]; // [altIdx][distIdx] 550nm km^-1
  terrainKm: number[]; // [distIdx]
}

export interface ShootBrief {
  recommendedArrivalClock: string;
  peakClock: string;
  windowStartClock: string;
  windowEndClock: string;
  durationMin: number;
  bearingDeg: number;
  compassDir: string;
  verdictEn: string;
  verdictZh: string;
  cameraTipEn: string;
  cameraTipZh: string;
}

export interface EventForecast {
  id: string; // e.g., day0_sunrise, day0_sunset, ...
  model: WeatherModel;
  geometry: SolarEventGeometry;
  vividnessIndex: number; // 0.00..2.50 calibrated SunsetBot scale
  rawVividnessIndex: number; // pre-aerosol vividness
  probabilityPct: number; // 0..100 intuitive probability
  tier: VividnessTier;
  peakColorHex: string;
  colorStripHex: string[]; // 12 color stops across glow timeline
  aerosol: AerosolProfile;
  clouds: CloudAnalysis;
  timeline: GlowTimelinePoint[];
  peakPoint: GlowTimelinePoint;
  crossSection: CrossSectionGrid;
  columns: AtmosphericColumn[];
  phenomena: OpticalPhenomenon[];
  uncertainty: UncertaintyReport;
  shootBrief: ShootBrief;
}

export type ForecastSource =
  | 'snapshot'
  | 'live'
  | 'live_lite'
  | 'cached_live'
  | 'regional_proxy';

export interface ProxyReferenceInfo {
  slug: string;
  cityName: string;
  cityNameZh?: string;
  distanceKm: number;
}

export type RefreshSlotId =
  | 'midnight'
  | 'before_sunrise'
  | 'morning'
  | 'afternoon'
  | 'before_sunset';

export interface SnapshotManifestCity {
  slug: string;
  name: string;
  nameZh?: string;
  nameJa?: string;
  region?: string;
  country?: string;
  lat: number;
  lon: number;
  elevationM?: number;
  timezone: string;
  generatedAtMs: number;
  slotId: RefreshSlotId;
  todaySunsetVividness?: number;
  tomorrowSunsetVividness?: number;
}

export interface SnapshotManifest {
  version: number;
  generatedAtMs: number;
  slotId: RefreshSlotId;
  nextScheduledUpdateMs: number;
  scheduleJst: readonly string[];
  cities: SnapshotManifestCity[];
}

export interface PreloadedCitySnapshot {
  version: number;
  slug: string;
  location: LocationPoint;
  generatedAtMs: number;
  slotId: RefreshSlotId;
  nextScheduledUpdateMs: number;
  timezone: string;
  utcOffsetSeconds: number;
  gfsEvents: EventForecast[];
  ecmwfEvents?: EventForecast[];
}

export interface PublicAccessPolicy {
  allowPublicLiveFallback: boolean;
  publicCooldownSec: number;
  publicHourlyQuota: number;
  adminBypassLimits: boolean;
}

export interface FullForecastBundle {
  location: LocationPoint;
  generatedAtMs: number;
  timezone: string;
  utcOffsetSeconds: number;
  activeModel: WeatherModel;
  events: EventForecast[]; // Six visible events. The stored bundle can include a fourth day.
  alternateModelEvents?: EventForecast[]; // Optional companion model for GFS vs ECMWF comparison
  source?: ForecastSource;
  snapshotSlotId?: RefreshSlotId;
  snapshotSlug?: string;
  nextScheduledUpdateMs?: number;
  proxyReference?: ProxyReferenceInfo;
  isLightweightLive?: boolean;
}

export interface WindyPickerTelemetry {
  lat: number;
  lon: number;
  overlay: string;
  formattedValue: string;
  rawValues: unknown;
}
