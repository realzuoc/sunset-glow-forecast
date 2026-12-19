import type {
  AodGrade,
  CloudGenusCode,
  EventKind,
  ForecastSource,
  Locale,
  OpticalPhenomenonId,
  ProxyReferenceInfo,
  RefreshSlotId,
  UncertaintyLevel,
  VividnessTier,
} from '../engine/types';

export interface TierLabelInfo {
  label: string;
  short: string;
  range: string;
}

export interface AodGradeInfo {
  label: string;
  desc: string;
}

export interface CloudGenusInfo {
  code: string;
  name: string;
  opticalNote: string;
}

export interface MethodologyEquation {
  symbol: string;
  title: string;
  formula: string;
  explanation: string;
}

export interface UiStrings {
  brand: {
    title: string;
    subtitle: string;
    tagline: string;
  };
  header: {
    searchPlaceholder: string;
    searchAriaLabel: string;
    searchNoResults: string;
    searchHint: string;
    searching: string;
    locateMe: string;
    locating: string;
    locateDenied: string;
    locateUnavailable: string;
    presetsLabel: string;
    modelLabel: string;
    gfsLabel: string;
    ecmwfLabel: string;
    langToggleTitle: string;
    settingsLabel: string;
    methodologyLabel: string;
    coordinatesLabel: string;
    elevationUnit: string;
    adminLabel: string;
    adminRootLabel: string;
    adminOpenAria: string;
    adminConsoleAria: string;
    preloadedBadge: string;
    liveSearchBadge: string;
  };
  source: {
    snapshotLabel: string;
    snapshotShort: string;
    liveLabel: string;
    liveShort: string;
    liveLiteLabel: string;
    liveLiteShort: string;
    cachedLiveLabel: string;
    cachedLiveShort: string;
    proxyLabel: string;
    proxyShort: string;
    generatedPrefix: string;
    snapshotTooltip: string;
    liveTooltip: string;
    liveLiteTooltip: string;
    cachedLiveTooltip: string;
    proxyTooltip: string;
  };
  rateLimit: {
    disabledTitle: string;
    disabledMessage: string;
    cooldownTitle: string;
    cooldownMessage: string;
    quotaTitle: string;
    quotaMessage: string;
    retryInPrefix: string;
    secondsUnit: string;
    preloadedHint: string;
  };
  astroFallback: {
    eyebrow: string;
    title: string;
    body: string;
    windyHint: string;
    sunriseLabel: string;
    sunsetLabel: string;
    goldenHourLabel: string;
    blueHourLabel: string;
    azimuthLabel: string;
    retryLiveBtn: string;
  };
  admin: {
    gateEyebrow: string;
    gateTitle: string;
    gateSubtitle: string;
    usernameLabel: string;
    usernamePlaceholder: string;
    passwordLabel: string;
    passwordPlaceholder: string;
    signInBtn: string;
    verifyingBtn: string;
    invalidCredentials: string;
    ownerOnlyNotice: string;
    closeLabel: string;
    consoleEyebrow: string;
    consoleTitle: string;
    sessionActiveLabel: string;
    signOutBtn: string;
    closeBtn: string;
    tabOverview: string;
    tabLimits: string;
    tabKeys: string;
    tabDiagnostics: string;
    kpiPreloadedCities: string;
    kpiJapanLabel: string;
    kpiGlobalLabel: string;
    kpiLastSnapshot: string;
    kpiNextRefresh: string;
    kpiCurrentLocation: string;
    scheduleTitle: string;
    scheduleSubtitle: string;
    slotActiveBadge: string;
    actionsTitle: string;
    forceRefreshBtn: string;
    forceRefreshDone: string;
    clearCachesBtn: string;
    clearCachesDone: string;
    workflowLinkLabel: string;
    workflowLinkDesc: string;
    noManifestNotice: string;
    countdownNow: string;
    limitsTitle: string;
    limitsSubtitle: string;
    bypassLabel: string;
    bypassDesc: string;
    fallbackLabel: string;
    fallbackDesc: string;
    cooldownLabel: string;
    cooldownHint: string;
    quotaLabel: string;
    quotaHint: string;
    usageTitle: string;
    usageRollingLabel: string;
    usageLastCallLabel: string;
    usageNever: string;
    resetUsageBtn: string;
    resetUsageDone: string;
    savePolicyBtn: string;
    policySavedFeedback: string;
    resetPolicyBtn: string;
    keysTitle: string;
    keysSecurityNotice: string;
    windyKeyLabel: string;
    windyKeyPlaceholder: string;
    windyKeyHint: string;
    windyKeyActive: string;
    windyKeyFallback: string;
    saveKeyBtn: string;
    keySavedFeedback: string;
    resetKeyBtn: string;
    getKeyLink: string;
    diagTitle: string;
    diagLead: string;
    diagLocation: string;
    diagModel: string;
    diagSource: string;
    diagGenerated: string;
    diagTimezone: string;
    diagColEvent: string;
    diagColLocal: string;
    diagColUtc: string;
    diagColSource: string;
    diagColVividness: string;
    diagColCloud: string;
    diagColAod: string;
    diagEmpty: string;
    customSearchesTitle: string;
    customSearchesSubtitle: string;
    customSearchesInspectBtn: string;
    customSearchesClearBtn: string;
    customSearchesClearDone: string;
    customSearchesEmpty: string;
  };
  settings: {
    title: string;
    windyKeyLabel: string;
    windyKeyPlaceholder: string;
    windyKeyHint: string;
    windyKeyActive: string;
    windyKeyFallback: string;
    saveBtn: string;
    savedFeedback: string;
    resetBtn: string;
    getKeyLink: string;
    closeLabel: string;
  };
  strip: {
    sectionTitle: string;
    sectionSubtitle: string;
    vividnessShort: string;
    probabilityShort: string;
    aodShort: string;
    deltaTooltip: string;
    loadingText: string;
    emptyText: string;
  };
  dossier: {
    eyebrow: string;
    vividnessLabel: string;
    vividnessScaleHint: string;
    probabilityLabel: string;
    rawScoreLabel: string;
    hazePenaltyLabel: string;
    noHazePenalty: string;
    modelAgreementLabel: string;
    agreementHigh: string;
    agreementModerate: string;
    agreementDivergent: string;
    vsModel: string;
    pickerTitle: string;
    pickerCoords: string;
    telemetryTitle: string;
    glowWindowLabel: string;
    glowWindowSub: string;
    solarGeometryLabel: string;
    solarSpeedUnit: string;
    cloudBaseLabel: string;
    cloudBaseSub: string;
    penetrationLabel: string;
    edgeDistanceLabel: string;
    openHorizon: string;
    cloudCoverLabel: string;
    cloudCoverSub: string;
    aerosolLabel: string;
    opticalHorizonSub: string;
    phenomenaTitle: string;
    phenomenaEmpty: string;
    likelihoodHigh: string;
    likelihoodModerate: string;
    uncertaintyTitle: string;
    factorSaturation: string;
    factorBoundary: string;
    factorWind: string;
    factorBlocking: string;
    fieldBriefTitle: string;
    arrivalLabel: string;
    goldenHourLabel: string;
    blueHourLabel: string;
    bearingLabel: string;
    cameraGuidanceLabel: string;
    methodologyLink: string;
    selectEventHint: string;
    durationMinUnit: string;
    peakTag: string;
    targetValidPrefix: string;
    targetUtcLabel: string;
    proxyCalloutTitle: string;
    fetchExactLiveBtn: string;
    fetchingExactLiveBtn: string;
    singleModelNote: string;
    compareWithEcmwf: string;
    compareWithGfs: string;
    loadingCompanionModel: string;
  };
  workspace: {
    mapTitle: string;
    analysisTitle: string;
    analysisSubtitle: string;
  };
  methodology: {
    eyebrow: string;
    title: string;
    subtitle: string;
    closeBtn: string;
    sectionPhysicsTitle: string;
    sectionPhysicsLead: string;
    equations: MethodologyEquation[];
    sectionTiersTitle: string;
    sectionTiersLead: string;
    colTier: string;
    colRange: string;
    colAppearance: string;
    tierAppearances: Record<VividnessTier, string>;
    sectionAodTitle: string;
    sectionAodLead: string;
    colAodRange: string;
    colAodGrade: string;
    colAodEffect: string;
    sectionCloudTitle: string;
    sectionCloudLead: string;
    colCloudCode: string;
    colCloudName: string;
    colCloudOptics: string;
    windyTipsTitle: string;
    windyTips: string[];
    sectionAttributionTitle: string;
    attributionBody: string;
  };
}

const EN_STRINGS: UiStrings = {
  brand: {
    title: 'RosySky',
    subtitle: 'Atmospheric Glow Observatory',
    tagline: '2D Earth-Curvature Ray Tracing & CAMS Aerosol Radiative Transfer',
  },
  header: {
    searchPlaceholder: 'Search city, landmark, or lat, lon…',
    searchAriaLabel: 'Search forecast location by city name or latitude and longitude',
    searchNoResults: 'No matching locations found. Try a city name or "lat, lon".',
    searchHint: 'Type a city or coordinates (e.g. 35.68, 139.76)',
    searching: 'Searching global gazetteer…',
    locateMe: 'Locate',
    locating: 'Locating…',
    locateDenied: 'Location permission denied',
    locateUnavailable: 'Geolocation unavailable',
    presetsLabel: 'Observatory Presets',
    modelLabel: 'NWP Model',
    gfsLabel: 'GFS 0.25°',
    ecmwfLabel: 'ECMWF IFS',
    langToggleTitle: 'Switch language to Simplified Chinese',
    settingsLabel: 'API & Map Settings',
    methodologyLabel: 'Physics Guide',
    coordinatesLabel: 'Coordinates',
    elevationUnit: 'm',
    adminLabel: 'Admin',
    adminRootLabel: 'Admin · Root',
    adminOpenAria: 'Open administrator sign-in',
    adminConsoleAria: 'Open root administrator console',
    preloadedBadge: 'Preloaded',
    liveSearchBadge: 'Live',
  },
  source: {
    snapshotLabel: 'Preloaded Snapshot',
    snapshotShort: 'Snapshot',
    liveLabel: 'Live Dual-Model',
    liveShort: 'Live Dual-Model',
    liveLiteLabel: 'On-Demand Live',
    liveLiteShort: 'On-Demand Live',
    cachedLiveLabel: 'Slot Cache',
    cachedLiveShort: 'Slot Cache',
    proxyLabel: 'Regional Proxy',
    proxyShort: 'Proxy',
    generatedPrefix: 'Updated',
    snapshotTooltip: 'Served instantly from scheduled precomputed atmospheric snapshot (0 live API calls).',
    liveTooltip: 'Computed directly from live dual-model Open-Meteo (GFS + ECMWF) & CAMS aerosol endpoints.',
    liveLiteTooltip: 'Lightweight single-model on-demand forecast computed from live Open-Meteo & CAMS data.',
    cachedLiveTooltip: 'Served from local slot cache of a recent live atmospheric query.',
    proxyTooltip: 'Atmospheric cloud and aerosol columns referenced from the nearest preloaded station, paired with exact local solar geometry.',
  },
  rateLimit: {
    disabledTitle: 'Live API fallback paused',
    disabledMessage: 'Public live forecast queries for non-preloaded cities are currently disabled by site policy.',
    cooldownTitle: 'Cooldown active',
    cooldownMessage: 'Please wait briefly before requesting another live non-preloaded city.',
    quotaTitle: 'Hourly live quota reached',
    quotaMessage: 'Public rolling-hour live API quota has been reached to protect upstream weather services.',
    retryInPrefix: 'Retry in',
    secondsUnit: 's',
    preloadedHint: 'All preloaded Japan & global observatory cities remain instant with zero quota usage.',
  },
  astroFallback: {
    eyebrow: 'Astronomical Ephemeris Mode',
    title: 'Exact Local Sunrise / Sunset & Live Windy Clouds Available',
    body: 'This location is over 120 km from the nearest preloaded station and live weather quota is temporarily paused. Exact local sunrise/sunset clocks, solar azimuth, and interactive Windy cloud layers remain fully available while waiting for live quota.',
    windyHint: 'Inspect real-time High, Mid, and Low cloud overlays along the solar azimuth ray on the Windy map below.',
    sunriseLabel: 'Sunrise',
    sunsetLabel: 'Sunset',
    goldenHourLabel: 'Golden Hour',
    blueHourLabel: 'Blue Hour',
    azimuthLabel: 'Azimuth',
    retryLiveBtn: 'Retry Live Forecast',
  },
  admin: {
    gateEyebrow: 'Administrator Gate',
    gateTitle: 'Observatory Root Access',
    gateSubtitle: 'Sign in with site-owner credentials to manage API keys, public rate limits, snapshots, and diagnostics.',
    usernameLabel: 'Username',
    usernamePlaceholder: 'Enter administrator username',
    passwordLabel: 'Password',
    passwordPlaceholder: 'Enter password',
    signInBtn: 'Authenticate',
    verifyingBtn: 'Verifying…',
    invalidCredentials: 'Invalid administrator credentials. Please verify username and password.',
    ownerOnlyNotice: 'Restricted to the site owner. Credentials are verified locally via salted SHA-256 digest; session stays scoped to this browser tab.',
    closeLabel: 'Close administrator dialog',
    consoleEyebrow: 'Root Administrator Console',
    consoleTitle: 'Observatory Control & Diagnostics',
    sessionActiveLabel: 'Root session active (tab-scoped)',
    signOutBtn: 'Sign Out',
    closeBtn: 'Close',
    tabOverview: 'Overview & Snapshots',
    tabLimits: 'Rate Limits & Access',
    tabKeys: 'API Keys & Settings',
    tabDiagnostics: 'Algorithm Diagnostics',
    kpiPreloadedCities: 'Preloaded Manifest Cities',
    kpiJapanLabel: 'Japan',
    kpiGlobalLabel: 'Global',
    kpiLastSnapshot: 'Latest Snapshot Slot',
    kpiNextRefresh: 'Next Scheduled JST Refresh',
    kpiCurrentLocation: 'Active Target Station',
    scheduleTitle: '5 Daily Scheduled JST Snapshot Windows',
    scheduleSubtitle: 'Precomputed via GitHub Actions so Japan & showcase cities load instantly without hitting public Open-Meteo rate limits.',
    slotActiveBadge: 'Latest',
    actionsTitle: 'Manual Operations & Automation',
    forceRefreshBtn: 'Force Live Refresh Current City',
    forceRefreshDone: 'Live refresh triggered',
    clearCachesBtn: 'Clear All Caches',
    clearCachesDone: 'All local caches cleared',
    workflowLinkLabel: 'Trigger GitHub Actions · Update Forecasts',
    workflowLinkDesc: 'Manually dispatch the scheduled snapshot generator workflow on GitHub.',
    noManifestNotice: 'Static snapshot manifest not loaded yet. Live API mode is active.',
    countdownNow: 'Imminent',
    limitsTitle: 'Public Live API Access Policy',
    limitsSubtitle: 'Controls how non-preloaded custom searches use live Open-Meteo & CAMS APIs. Preloaded cities never consume quota.',
    bypassLabel: 'Admin Bypass Limits',
    bypassDesc: 'Allow signed-in root administrators to query any location with no cooldown or hourly cap.',
    fallbackLabel: 'Allow Public Live Fallback for Non-Preloaded Cities',
    fallbackDesc: 'Permit public visitors to fetch live NWP data when searching outside preloaded snapshots.',
    cooldownLabel: 'Public Cooldown (sec)',
    cooldownHint: 'Minimum wait interval between consecutive public live API fetches (0–3600s).',
    quotaLabel: 'Public Hourly Live Quota',
    quotaHint: 'Maximum live non-preloaded queries per rolling 60-minute window (0–500).',
    usageTitle: 'Rolling 60-Minute Live Usage',
    usageRollingLabel: 'Used in last hour',
    usageLastCallLabel: 'Last live fetch',
    usageNever: 'None recorded',
    resetUsageBtn: 'Reset Quota Counter',
    resetUsageDone: 'Counter reset',
    savePolicyBtn: 'Save Policy',
    policySavedFeedback: 'Policy saved',
    resetPolicyBtn: 'Reset Defaults',
    keysTitle: 'API Keys & Sensitive Configuration',
    keysSecurityNotice: 'Removed from public navigation. Only authenticated root administrators can inspect or override upstream service keys.',
    windyKeyLabel: 'Windy Map Forecast API Key',
    windyKeyPlaceholder: 'Enter Windy Map Forecast API key…',
    windyKeyHint: 'Stored in browser localStorage and used to initialize the interactive Windy synoptic layer canvas.',
    windyKeyActive: 'Custom Windy API key configured',
    windyKeyFallback: 'Using built-in observatory default key',
    saveKeyBtn: 'Save API Key',
    keySavedFeedback: 'Key saved',
    resetKeyBtn: 'Reset Default',
    getKeyLink: 'Manage keys at api.windy.com/keys',
    diagTitle: 'Radiative-Transfer Target Hour Verification',
    diagLead: 'Every event below verifies that NWP cloud profiles and CAMS AOD are extracted at the exact astronomical sunrise/sunset forecast hour (UTC), never current wall-clock time.',
    diagLocation: 'Location',
    diagModel: 'Active NWP',
    diagSource: 'Source',
    diagGenerated: 'Generated (UTC)',
    diagTimezone: 'Timezone',
    diagColEvent: 'Event ID',
    diagColLocal: 'Local Target',
    diagColUtc: 'Forecast Target (UTC)',
    diagColSource: 'Source',
    diagColVividness: 'Raw → Final',
    diagColCloud: 'Cloud Base / Low',
    diagColAod: 'AOD-550',
    diagEmpty: 'No forecast bundle loaded yet. Select a location to inspect event diagnostics.',
    customSearchesTitle: 'Recent Custom Searches',
    customSearchesSubtitle: 'Non-preloaded global cities and custom coordinates queried in this browser (up to 20 unique entries).',
    customSearchesInspectBtn: 'Inspect',
    customSearchesClearBtn: 'Clear Log',
    customSearchesClearDone: 'Log cleared',
    customSearchesEmpty: 'No custom (non-preloaded) cities searched yet. Global searches and map clicks will appear here.',
  },
  settings: {
    title: 'Observatory Settings',
    windyKeyLabel: 'Windy Map Forecast API Key',
    windyKeyPlaceholder: 'Enter Windy Map Forecast API key…',
    windyKeyHint:
      'Stored locally in your browser (localStorage). Used to initialize the live interactive Windy weather layer canvas.',
    windyKeyActive: 'Custom API key active',
    windyKeyFallback: 'Using built-in observatory key',
    saveBtn: 'Save Key',
    savedFeedback: 'Saved',
    resetBtn: 'Reset Default',
    getKeyLink: 'Get a free Windy API key',
    closeLabel: 'Close settings',
  },
  strip: {
    sectionTitle: '72-Hour Twilight Outlook',
    sectionSubtitle: 'Six upcoming sunrise & sunset radiative windows',
    vividnessShort: 'VIVID',
    probabilityShort: 'PROB',
    aodShort: 'AOD',
    deltaTooltip: 'Model difference vs companion NWP run',
    loadingText: 'Computing 16-column solar ray paths…',
    emptyText: 'No twilight forecast events available for this location.',
  },
  dossier: {
    eyebrow: 'Selected Twilight Dossier',
    vividnessLabel: 'Vividness Index',
    vividnessScaleHint: 'SunsetBot 0.00–2.50 scale',
    probabilityLabel: 'Glow Probability',
    rawScoreLabel: 'Pre-Aerosol Raw',
    hazePenaltyLabel: 'Haze Penalty',
    noHazePenalty: 'Minimal haze loss',
    modelAgreementLabel: 'Dual-Model Spread',
    agreementHigh: 'High Agreement',
    agreementModerate: 'Moderate Spread',
    agreementDivergent: 'Divergent',
    vsModel: 'vs',
    pickerTitle: 'Windy Live Picker',
    pickerCoords: 'Sampled Point',
    telemetryTitle: 'Atmospheric Telemetry',
    glowWindowLabel: 'Glow Window',
    glowWindowSub: 'Start · Peak · End',
    solarGeometryLabel: 'Solar Azimuth & Speed v',
    solarSpeedUnit: 'km/min',
    cloudBaseLabel: 'Cloud Base h_CB → h_CB,eq',
    cloudBaseSub: 'Geometric to optical equivalent',
    penetrationLabel: 'Max Penetration 2√(2Rh_eq)',
    edgeDistanceLabel: 'Cloud Edge |l|',
    openHorizon: 'Open horizon',
    cloudCoverLabel: 'Local / Blocking Cloud',
    cloudCoverSub: 'Overhead canvas vs sunward path',
    aerosolLabel: 'CAMS 550nm AOD',
    opticalHorizonSub: 'Optical horizon hₓ',
    phenomenaTitle: 'Secondary Optical Phenomena',
    phenomenaEmpty:
      'No secondary halo, pillar, or crepuscular alerts detected along the azimuth ray path.',
    likelihoodHigh: 'High',
    likelihoodModerate: 'Moderate',
    uncertaintyTitle: '4-Factor Forecast Uncertainty',
    factorSaturation: 'Saturation Margin',
    factorBoundary: 'Boundary Gradient',
    factorWind: 'Cloud-Level Azimuth Wind',
    factorBlocking: 'Blocking Clutter',
    fieldBriefTitle: 'Photographer Field Brief',
    arrivalLabel: 'Recommended Arrival',
    goldenHourLabel: 'Golden Hour',
    blueHourLabel: 'Blue Hour',
    bearingLabel: 'Compass Bearing',
    cameraGuidanceLabel: 'Exposure & Composition Note',
    methodologyLink: 'Inspect physical equations & tier scale',
    selectEventHint: 'Select a sunrise or sunset window above to inspect its full atmospheric dossier.',
    durationMinUnit: 'min',
    peakTag: 'Peak',
    targetValidPrefix: 'Weather valid for',
    targetUtcLabel: 'Forecast hour',
    proxyCalloutTitle: 'Regional Reference Station',
    fetchExactLiveBtn: 'Fetch Exact Live Data',
    fetchingExactLiveBtn: 'Fetching Live Data…',
    singleModelNote: 'Lightweight single-model forecast',
    compareWithEcmwf: 'Compare with ECMWF',
    compareWithGfs: 'Compare with GFS',
    loadingCompanionModel: 'Loading companion…',
  },
  workspace: {
    mapTitle: 'Interactive Synoptic Cloud & Wind Map',
    analysisTitle: 'Deep Atmospheric Analysis Lab',
    analysisSubtitle:
      'Azimuth cross-section, twilight luminance curve, thermodynamic sounding, and 16-station ray-path telemetry',
  },
  methodology: {
    eyebrow: 'Physical Model & Reference',
    title: 'SunsetBot Radiative-Transfer Methodology',
    subtitle:
      'Quantitative forecasting of twilight glow vividness, optical penetration distance, and aerosol attenuation',
    closeBtn: 'Close guide',
    sectionPhysicsTitle: '1. Core Geometric & Radiative Equations',
    sectionPhysicsLead:
      'Unlike naive cloud-cover percentages, high-altitude twilight burns depend on Earth-curvature geometry, whether sunlight passes beneath the cloud deck without hitting distant low clouds, and how much 550 nm aerosol extinction attenuates the oblique beam.',
    equations: [
      {
        symbol: 'h(l)',
        title: 'Earth-Curvature Parabolic Ray Height',
        formula: 'h(l) = l² / (2R),   R = 6371.393 km',
        explanation:
          'A grazing solar ray tangent to Earth rises quadratically with distance l from the tangent vertex. A cloud at altitude h_CB catches twilight only where the ray parabola clears terrain and distant blocking layers.',
      },
      {
        symbol: '|l_f|_max',
        title: 'Sunset Glow Triangle Penetration Limit',
        formula: '|l_f|_max = 2 · √(2 · R · h_CB,eq)',
        explanation:
          'Maximum horizontal distance sunlight can travel through the atmosphere and still illuminate a cloud deck of optical equivalent base height h_CB,eq = max(0, h_CB − h_x). Higher clouds stay lit far longer after sunset.',
      },
      {
        symbol: 'v',
        title: 'Twilight Linear Sweep Speed',
        formula: 'v = −R · (dφ / dt)  [km/min]',
        explanation:
          'Speed at which the grazing tangent vertex sweeps across Earth’s surface along the solar azimuth. Higher latitudes and solstices slow v down, stretching twilight burns across longer windows.',
      },
      {
        symbol: 'h_x',
        title: 'Optical Equivalent Surface Height',
        formula: 'β(h_x) = 0.02 km⁻¹  (550 nm CAMS extinction)',
        explanation:
          'Dense boundary-layer haze effectively lifts Earth’s opaque horizon from 0 km up to h_x, where vertical extinction falls below 0.02 km⁻¹. Rays grazing below h_x are extinguished before reaching overhead clouds.',
      },
      {
        symbol: 'I(λ)',
        title: 'Rayleigh vs. Mie Spectral Attenuation',
        formula: 'τ_R(λ) ∝ λ⁻⁴   vs.   τ_Mie(λ) ∝ λ⁻α (α ≈ 0.8–1.5)',
        explanation:
          'Clean air scatters blue light strongly (λ⁻⁴), turning grazing sunlight into vivid vermilion and crimson. Excess aerosols (high AOD) add weakly wavelength-selective Mie extinction, desaturating and dimming the burn.',
      },
    ],
    sectionTiersTitle: '2. SunsetBot 9-Tier Vividness Index Reference',
    sectionTiersLead:
      'Calibrated on the empirical 0.001–2.50 vividness scale combining illuminated cloud area, peak path-transmitted luminance, chromatic purity, and dwell duration.',
    colTier: 'Tier',
    colRange: 'Index Range',
    colAppearance: 'Visual Sky Signature',
    tierAppearances: {
      none: 'Clear sky or completely blocked horizon; no illuminated cloud glow.',
      faint: 'Barely perceptible pastel peach tint on isolated distant wisps.',
      small: 'Localized warm yellow-orange ribbon near the sunward horizon.',
      small_mod: 'Clear amber to coral glow spanning 20°–45° of azimuth.',
      moderate: 'Distinct fiery orange-red burn across mid or high cloud patches.',
      mod_big: 'Rich vermilion canopy expanding well above 30° elevation.',
      imperfect_big: 'Strong overhead crimson burn with slight haze softening or gaps.',
      typical_big: 'Classic full-sky fiery crimson & molten-gold burn with strong reflection.',
      premium_big: 'Exceptional multi-layered scarlet & magenta dome lasting 20+ minutes.',
      century: 'Rare historic burn: luminous neon-crimson zenith-to-horizon immersion.',
    },
    sectionAodTitle: '3. CAMS 550 nm Aerosol Optical Depth (AOD) Grades',
    sectionAodLead:
      'Adapted from SunsetBot Table 2.3. Low-level humidity further amplifies aerosol extinction via hygroscopic particle growth.',
    colAodRange: '550 nm AOD',
    colAodGrade: 'Transparency Grade',
    colAodEffect: 'Optical Impact on Glow',
    sectionCloudTitle: '4. WMO Cloud Genus Optical Ranking',
    sectionCloudLead:
      'Mid- and high-tropospheric sheet clouds (As > Cs > Ac > Ci > Cb anvil) produce the broadest, cleanest light-scattering canvases.',
    colCloudCode: 'Code',
    colCloudName: 'Cloud Genus',
    colCloudOptics: 'Optical Scattering Role',
    windyTipsTitle: 'Windy Map Verification Tips',
    windyTips: [
      'Switch between High Clouds, Medium Clouds, and Low Clouds overlays along the drawn solar azimuth ray (0 → 650 km).',
      'Ideal burn signature: 40–85% Mid/High cloud directly over your location (0–150 km) paired with a clear gap (<25% low/total cloud) 250–550 km toward the sun.',
      'Compare GFS 0.25° and ECMWF IFS runs—when cloud-edge timing agrees within 100 km, confidence rises substantially.',
    ],
    sectionAttributionTitle: '5. Data Sources & Scientific Attribution',
    attributionBody:
      'Physical formulation inspired by SunsetBot (sunsetbot.top/halo/) optical twilight radiative-transfer principles. Live atmospheric columns and vertical pressure soundings are fetched from Open-Meteo (NOAA GFS 0.25°, ECMWF IFS) and Copernicus CAMS Global Atmospheric Composition forecasts. Interactive synoptic map layers are powered by the Windy Map Forecast API.',
  },
};

const ZH_STRINGS: UiStrings = {
  brand: {
    title: 'RosySky',
    subtitle: '霞光观测台',
    tagline: '二维地球曲率抛物线光路追踪 · CAMS 气溶胶辐射传输预报',
  },
  header: {
    searchPlaceholder: '搜索全球城市、地标或经纬度 (如 39.9, 116.4)…',
    searchAriaLabel: '按城市名称或经纬度搜索预报地点',
    searchNoResults: '未找到匹配地点，请尝试城市名或输入“纬度, 经度”。',
    searchHint: '输入城市名或经纬度坐标 (例如 31.23, 121.47)',
    searching: '正在检索全球地名库…',
    locateMe: '定位',
    locating: '定位中…',
    locateDenied: '未授予位置权限',
    locateUnavailable: '无法获取当前位置',
    presetsLabel: '经典机位预设',
    modelLabel: '数值模式',
    gfsLabel: 'GFS 0.25°',
    ecmwfLabel: 'ECMWF IFS',
    langToggleTitle: '切换界面语言为 English',
    settingsLabel: 'API 与地图设置',
    methodologyLabel: '预报原理',
    coordinatesLabel: '观测坐标',
    elevationUnit: '米',
    adminLabel: '管理',
    adminRootLabel: '管理员',
    adminOpenAria: '打开管理员登录入口',
    adminConsoleAria: '打开管理员主控台',
    preloadedBadge: '预载',
    liveSearchBadge: '实时查询',
  },
  source: {
    snapshotLabel: '定时预载快照',
    snapshotShort: '预载快照',
    liveLabel: '实时双模型',
    liveShort: '实时双模型',
    liveLiteLabel: '按需实时',
    liveLiteShort: '按需实时',
    cachedLiveLabel: '时段本地缓存',
    cachedLiveShort: '时段缓存',
    proxyLabel: '区域参考快照',
    proxyShort: '参考',
    generatedPrefix: '更新于',
    snapshotTooltip: '直接读取定时预计算的静默气象快照（零实时 API 消耗）。',
    liveTooltip: '实时拉取 Open-Meteo 双数值模式（GFS + ECMWF）与 CAMS 气溶胶数据计算得出。',
    liveLiteTooltip: '基于单数值模式与 CAMS 气溶胶按需计算的轻量级实时预报。',
    cachedLiveTooltip: '命中当前时段对近期实时气象请求的本地缓存。',
    proxyTooltip: '大气云层与气溶胶廓线引用邻近预载站点快照，并结合当前位置精确天文日出日落时刻计算。',
  },
  rateLimit: {
    disabledTitle: '实时查询已暂停',
    disabledMessage: '当前站点策略已关闭非预载城市的公开实时 API 查询。',
    cooldownTitle: '请求冷却中',
    cooldownMessage: '请稍候片刻再查询下一个非预载城市的实时数据。',
    quotaTitle: '已达每小时实时配额上限',
    quotaMessage: '公开访客过去 60 分钟的实时 API 配额已用尽，以保护上游气象接口稳定。',
    retryInPrefix: '可重试倒计时',
    secondsUnit: '秒',
    preloadedHint: '所有预载日本与经典观测城市均零配额瞬时加载。',
  },
  astroFallback: {
    eyebrow: '本地天文回退模式',
    title: '本地精确日出日落时刻与 Windy 实时云图可用',
    body: '当前地点距最近预载站点超过 120 km，公开实时气象配额暂受限制或处于离线状态。本地精确日出日落时刻、太阳方位角与交互式 Windy 实时云图仍完全可用，等待配额恢复后即可获取完整大气廓线。',
    windyHint: '可在下方 Windy 地图中沿太阳方位角光路查看高/中/低实时云层分布。',
    sunriseLabel: '日出',
    sunsetLabel: '日落',
    goldenHourLabel: '黄金时刻',
    blueHourLabel: '蓝调时刻',
    azimuthLabel: '太阳方位',
    retryLiveBtn: '重试实时气象',
  },
  admin: {
    gateEyebrow: '管理员认证',
    gateTitle: '观测台主控登录',
    gateSubtitle: '使用站点管理员凭据登录，以管理 API 密钥、公开限流策略、预载快照与算法时间戳诊断。',
    usernameLabel: '用户名',
    usernamePlaceholder: '输入管理员用户名',
    passwordLabel: '密码',
    passwordPlaceholder: '输入管理员密码',
    signInBtn: '验证登录',
    verifyingBtn: '正在校验…',
    invalidCredentials: '用户名或密码错误，请核对后重试。',
    ownerOnlyNotice: '仅限站点所有者使用。凭据在本地通过加盐 SHA-256 摘要校验，会话仅在当前浏览器标签页内有效。',
    closeLabel: '关闭管理员窗口',
    consoleEyebrow: '观测台主控台',
    consoleTitle: '站点控制与算法诊断',
    sessionActiveLabel: '管理员会话已激活（当前标签页有效）',
    signOutBtn: '退出登录',
    closeBtn: '关闭',
    tabOverview: '总览与快照',
    tabLimits: '限流与访问策略',
    tabKeys: 'API 密钥与设置',
    tabDiagnostics: '算法与时间戳诊断',
    kpiPreloadedCities: '预载快照城市数',
    kpiJapanLabel: '日本',
    kpiGlobalLabel: '国际',
    kpiLastSnapshot: '最新快照档期',
    kpiNextRefresh: '下次 JST 定时更新',
    kpiCurrentLocation: '当前观测站点',
    scheduleTitle: '每日 5 档 JST 定时预计算窗口',
    scheduleSubtitle: '由 GitHub Actions 自动生成静态气象快照，日本及热门观测点秒开且零实时 API 消耗。',
    slotActiveBadge: '当前档',
    actionsTitle: '运维操作与自动化工作流',
    forceRefreshBtn: '强制实时刷新当前城市',
    forceRefreshDone: '已触发实时刷新',
    clearCachesBtn: '清空全部本地缓存',
    clearCachesDone: '本地缓存已清空',
    workflowLinkLabel: '前往 GitHub Actions · 触发 Update Forecasts',
    workflowLinkDesc: '在 GitHub 仓库手动运行全量预报快照更新工作流。',
    noManifestNotice: '尚未加载静态快照清单，当前处于实时 API 运行模式。',
    countdownNow: '即将更新',
    limitsTitle: '公开实时 API 访问与限流策略',
    limitsSubtitle: '约束访客搜索非预载城市时的实时 Open-Meteo 与 CAMS 请求频率；预载城市始终免限流。',
    bypassLabel: '管理员豁免限流',
    bypassDesc: '允许已登录的管理员无视冷却与配额，随时实时查询任意地点。',
    fallbackLabel: '允许非预载城市公开实时回退',
    fallbackDesc: '允许普通访客在搜索预载快照以外的城市时自动发起实时天气查询。',
    cooldownLabel: '公开查询冷却时间（秒）',
    cooldownHint: '相邻两次公开实时 API 请求之间的最短等待时间（0–3600 秒）。',
    quotaLabel: '公开每小时实时配额',
    quotaHint: '滚动 60 分钟窗口内允许的最大非预载城市实时查询次数（0–500）。',
    usageTitle: '滚动 60 分钟实时请求统计',
    usageRollingLabel: '近 1 小时已用',
    usageLastCallLabel: '最近一次实时请求',
    usageNever: '暂无记录',
    resetUsageBtn: '重置配额计数',
    resetUsageDone: '计数已重置',
    savePolicyBtn: '保存策略',
    policySavedFeedback: '策略已保存',
    resetPolicyBtn: '恢复默认',
    keysTitle: 'API 密钥与敏感站点配置',
    keysSecurityNotice: '已从公开导航栏彻底移除。仅通过认证的站点管理员可查看或修改上游服务密钥。',
    windyKeyLabel: 'Windy Map Forecast API 密钥',
    windyKeyPlaceholder: '输入 Windy Map Forecast API Key…',
    windyKeyHint: '保存在本地浏览器 localStorage，用于初始化交互式 Windy 实时气象图层。',
    windyKeyActive: '当前已启用自定义 Windy API 密钥',
    windyKeyFallback: '当前使用观测台内置默认密钥',
    saveKeyBtn: '保存密钥',
    keySavedFeedback: '密钥已保存',
    resetKeyBtn: '恢复默认',
    getKeyLink: '前往 api.windy.com/keys 管理密钥',
    diagTitle: '辐射传输目标预报时刻校验',
    diagLead: '下表逐项验证所有 6 个日出/日落时段均精确抽取对应天文时刻（UTC）的数值模式云廓线与 CAMS 气溶胶，而非当前系统时间。',
    diagLocation: '观测地点',
    diagModel: '当前模式',
    diagSource: '数据来源',
    diagGenerated: '生成时间 (UTC)',
    diagTimezone: '目标时区',
    diagColEvent: '事件 ID',
    diagColLocal: '本地目标时刻',
    diagColUtc: '预报目标时刻 (UTC)',
    diagColSource: '数据来源',
    diagColVividness: '原始 → 最终鲜艳度',
    diagColCloud: '云底 / 低云量',
    diagColAod: 'AOD-550',
    diagEmpty: '当前尚未加载预报数据包，请选择一个地点以查看逐时段诊断。',
    customSearchesTitle: '近期非预载城市查询',
    customSearchesSubtitle: '本浏览器近期查询的非预载全球城市与自定义坐标（按经纬度去重保留最近 20 条）。',
    customSearchesInspectBtn: '查看',
    customSearchesClearBtn: '清空记录',
    customSearchesClearDone: '记录已清空',
    customSearchesEmpty: '暂无非预载城市查询记录。搜索全球城市或点击地图自选坐标后将自动显示于此。',
  },
  settings: {
    title: '观测台设置',
    windyKeyLabel: 'Windy Map Forecast API 密钥',
    windyKeyPlaceholder: '输入您的 Windy Map Forecast API Key…',
    windyKeyHint:
      '仅保存在本地浏览器 (localStorage) 中，用于加载交互式 Windy 实时气象图层。',
    windyKeyActive: '已启用自定义 API 密钥',
    windyKeyFallback: '当前使用观测台默认密钥',
    saveBtn: '保存密钥',
    savedFeedback: '已保存',
    resetBtn: '恢复默认',
    getKeyLink: '前往 Windy 获取免费 API Key',
    closeLabel: '关闭设置',
  },
  strip: {
    sectionTitle: '未来 72 小时曙暮光展望',
    sectionSubtitle: '今明后三天共 6 个日出与日落辐射窗口',
    vividnessShort: '鲜艳度',
    probabilityShort: '概率',
    aodShort: 'AOD',
    deltaTooltip: '与对比数值模式的鲜艳度差值',
    loadingText: '正在计算太阳方位角 16 站大气光路剖面…',
    emptyText: '当前位置暂无可用的曙暮光预报数据。',
  },
  dossier: {
    eyebrow: '当前时段气象研判',
    vividnessLabel: '鲜艳度指数',
    vividnessScaleHint: 'SunsetBot 0.00–2.50 标度',
    probabilityLabel: '火烧云概率',
    rawScoreLabel: '去雾霾原始值',
    hazePenaltyLabel: '气溶胶衰减',
    noHazePenalty: '空气通透损耗极低',
    modelAgreementLabel: '双模式一致性',
    agreementHigh: '高度一致',
    agreementModerate: '中等分歧',
    agreementDivergent: '明显分歧',
    vsModel: '对比',
    pickerTitle: 'Windy 实时探针读数',
    pickerCoords: '探针采样点',
    telemetryTitle: '核心大气物理遥测',
    glowWindowLabel: '霞光窗口与时长',
    glowWindowSub: '开始 · 峰值 · 结束',
    solarGeometryLabel: '太阳方位角与线速度 v',
    solarSpeedUnit: 'km/min',
    cloudBaseLabel: '云底高度 h_CB → h_CB,eq',
    cloudBaseSub: '几何云底与光学等效云底',
    penetrationLabel: '最大穿透距 2√(2Rh_eq)',
    edgeDistanceLabel: '透光云边 |l|',
    openHorizon: '地平线通畅',
    cloudCoverLabel: '本地云量 / 光路遮挡',
    cloudCoverSub: '头顶画布与迎光路径阻挡',
    aerosolLabel: 'CAMS 550nm AOD',
    opticalHorizonSub: '光学等效地平线 hₓ',
    phenomenaTitle: '伴生大气光学现象预警',
    phenomenaEmpty: '当前太阳方位角光路下未检出明显日柱、冰晕或丁达尔隙光条件。',
    likelihoodHigh: '高概率',
    likelihoodModerate: '中等概率',
    uncertaintyTitle: '四因子预报不确定性诊断',
    factorSaturation: '饱和裕度',
    factorBoundary: '云边梯度',
    factorWind: '云层沿光路风速',
    factorBlocking: '远端低云杂波',
    fieldBriefTitle: '摄影师外拍行动简报',
    arrivalLabel: '建议到场时间',
    goldenHourLabel: '黄金时刻',
    blueHourLabel: '蓝调时刻',
    bearingLabel: '主光方位',
    cameraGuidanceLabel: '曝光与构图建议',
    methodologyLink: '查看完整物理公式与分档标准',
    selectEventHint: '请在上方选择一个日出或日落卡片，查看详细大气物理研判。',
    durationMinUnit: '分钟',
    peakTag: '峰值',
    targetValidPrefix: '预报对应时刻：',
    targetUtcLabel: '目标预报时刻',
    proxyCalloutTitle: '邻近预载站点参考',
    fetchExactLiveBtn: '获取本地实时气象',
    fetchingExactLiveBtn: '正在获取实时气象…',
    singleModelNote: '单模式按需轻量预报',
    compareWithEcmwf: '对比 ECMWF',
    compareWithGfs: '对比 GFS',
    loadingCompanionModel: '正在加载对比模式…',
  },
  workspace: {
    mapTitle: '交互式天气云图与风场观测',
    analysisTitle: '深度大气物理实验室',
    analysisSubtitle: '太阳方位角二维剖面、霞光亮度色度演变曲线、垂直探空与 16 站光路数据表',
  },
  methodology: {
    eyebrow: '物理模型与参考标度',
    title: 'SunsetBot 火烧云辐射传输预报原理',
    subtitle: '基于地球曲率几何光路、气溶胶光学厚度与多层云场分布的定量火烧云预报框架',
    closeBtn: '关闭原理指南',
    sectionPhysicsTitle: '1. 核心几何与辐射传输方程',
    sectionPhysicsLead:
      '火烧云的绚丽程度绝非“本地多云”即可决定，它取决于地球曲率下低仰角太阳光能否绕过远端低云阻挡、水平穿透数百公里照亮本地中高云底，并克服低层大气气溶胶消光。',
    equations: [
      {
        symbol: 'h(l)',
        title: '地球曲率抛物线光线方程',
        formula: 'h(l) = l² / (2R),   R = 6371.393 km',
        explanation:
          '与地表相切的掠射太阳光高度随距切点水平距离 l 按二次抛物线抬升。唯有光路抛物线在穿过远端地形与低云层后仍能触及高度 h_CB 的云底，火烧云才会被点亮。',
      },
      {
        symbol: '|l_f|_max',
        title: '火烧云光路三角最大穿透距',
        formula: '|l_f|_max = 2 · √(2 · R · h_CB,eq)',
        explanation:
          '太阳光线在光学等效云底高 h_CB,eq = max(0, h_CB − h_x) 下所能穿透照亮云底的最大水平距离。云底越高，日落后可被照亮的时间越长、范围越广。',
      },
      {
        symbol: 'v',
        title: '日落光路线性推进速度',
        formula: 'v = −R · (dφ / dt)  [km/min]',
        explanation:
          '切点沿太阳方位角在地表移动的线速度。高纬度地区或二至日前后 v 更小，晨昏光影演化更加从容，大烧持续时间显著拉长。',
      },
      {
        symbol: 'h_x',
        title: '光学等效地表高度',
        formula: 'β(h_x) = 0.02 km⁻¹  (550 nm CAMS 消光系数)',
        explanation:
          '近地面雾霾与高湿气溶胶会将有效不透明地平线由 0 km 抬升至消光系数降至 0.02 km⁻¹ 处的高度 h_x，迫使低空掠射光线提前消光。',
      },
      {
        symbol: 'I(λ)',
        title: '瑞利散射与米氏散射光谱衰减',
        formula: 'τ_R(λ) ∝ λ⁻⁴   对比   τ_Mie(λ) ∝ λ⁻α (α ≈ 0.8–1.5)',
        explanation:
          '洁净空气中强烈的 λ⁻⁴ 瑞利散射滤除蓝紫光，留下纯净炽热的朱红与洋红；当 AOD 偏高时，气溶胶米氏散射无差别削弱全波段亮度，使霞光发灰变暗。',
      },
    ],
    sectionTiersTitle: '2. SunsetBot 9 档鲜艳度参考标度',
    sectionTiersLead:
      '综合受光云盖面积、路径透射后峰值亮度、色度纯度与持续时间，标定于 0.001–2.50 鲜艳度体系。',
    colTier: '预报档位',
    colRange: '鲜艳度区间',
    colAppearance: '实景天象特征',
    tierAppearances: {
      none: '晴空无云或光路被远端厚云彻底封死，无火烧云显现。',
      faint: '仅天边零星高云带有一抹极淡的杏粉或微红余韵。',
      small: '太阳方位角附近出现小范围暖橙至橘红色晚霞带。',
      small_mod: '约 20°–45° 方位角内呈现清晰橘红与珊瑚色烧云。',
      moderate: '中高层云块铺展较明显的橙红火烧云，具备良好观赏性。',
      mod_big: '浓郁朱红霞光向高仰角蔓延，天幕覆盖度高、色彩饱和。',
      imperfect_big: '大面积深红烧云成型，但受轻度雾霾或局部云隙影响略有瑕疵。',
      typical_big: '典型漫天火烧云，赤金至深红铺满天际并倒映水面与城市。',
      premium_big: '极高通透度下的多层洋红、绯红史诗大烧，持续可达 20 分钟以上。',
      century: '罕见世纪级火烧云，从地平线直抵天顶的极高饱和度全天空燃霞。',
    },
    sectionAodTitle: '3. CAMS 550 nm 气溶胶光学厚度 (AOD) 等级表',
    sectionAodLead: '对应 SunsetBot 教程表 2.3，近地面相对湿度越高，吸湿增长效应越强。',
    colAodRange: '550 nm AOD',
    colAodGrade: '大气通透度',
    colAodEffect: '对霞光色彩与亮度的影响',
    sectionCloudTitle: '4. WMO 云属光学散射排位',
    sectionCloudLead:
      '中高空层状与波状云系（As > Cs > Ac > Ci > Cb 云砧）最易形成辽阔、纯净的大烧画布。',
    colCloudCode: '云属代码',
    colCloudName: '云属名称',
    colCloudOptics: '光学散射特性与拍霞表现',
    windyTipsTitle: 'Windy 实况云图交叉验证技巧',
    windyTips: [
      '沿着地图上绘制的太阳方位角光路（0 → 650 km）依次切换“高云 / 中云 / 低云”图层核验云层分布。',
      '理想大烧结构：本地头顶 0–150 km 存在 40–85% 的中高云画布，而迎光方向 250–550 km 存在明显低云/总云晴空窗口（<25%）。',
      '同时对比 GFS 0.25° 与 ECMWF IFS 两种模式，若云边位置分歧小于 100 km，预报可信度显著提高。',
    ],
    sectionAttributionTitle: '5. 数据来源与科学致谢',
    attributionBody:
      '物理模型参考 SunsetBot (sunsetbot.top/halo/) 的火烧云辐射传输与光学判据理论。实时垂直气压层廓线与云场数据来自 Open-Meteo (NOAA GFS 0.25°、ECMWF IFS) 及欧盟哥白尼 CAMS 全球大气成分预报；交互式天气底图由 Windy Map Forecast API 提供支持。',
  },
};

export function getStrings(locale: Locale): UiStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}

const TIER_MAP: Record<
  VividnessTier,
  { en: Omit<TierLabelInfo, 'range'>; zh: Omit<TierLabelInfo, 'range'>; range: string }
> = {
  none: {
    en: { label: 'No Glow', short: 'None' },
    zh: { label: '无火烧云', short: '无' },
    range: '0.00',
  },
  faint: {
    en: { label: 'Faint Glow', short: 'Faint' },
    zh: { label: '微微烧', short: '微烧' },
    range: '0.001–0.05',
  },
  small: {
    en: { label: 'Small Glow', short: 'Small' },
    zh: { label: '小烧', short: '小烧' },
    range: '0.05–0.20',
  },
  small_mod: {
    en: { label: 'Small–Moderate', short: 'Sm–Mod' },
    zh: { label: '小到中烧', short: '小中烧' },
    range: '0.20–0.40',
  },
  moderate: {
    en: { label: 'Moderate Glow', short: 'Moderate' },
    zh: { label: '中等烧', short: '中烧' },
    range: '0.40–0.60',
  },
  mod_big: {
    en: { label: 'Moderate–Big', short: 'Mod–Big' },
    zh: { label: '中到大烧', short: '中大烧' },
    range: '0.60–0.80',
  },
  imperfect_big: {
    en: { label: 'Imperfect Big Burn', short: 'Imp. Big' },
    zh: { label: '不完美大烧', short: '准大烧' },
    range: '0.80–1.00',
  },
  typical_big: {
    en: { label: 'Typical Big Burn', short: 'Big Burn' },
    zh: { label: '典型大烧', short: '大烧' },
    range: '1.00–1.50',
  },
  premium_big: {
    en: { label: 'Premium Big Burn', short: 'Premium' },
    zh: { label: '优质大烧', short: '优质大烧' },
    range: '1.50–2.00',
  },
  century: {
    en: { label: 'Century Burn', short: 'Century' },
    zh: { label: '世纪大烧', short: '世纪大烧' },
    range: '2.00–2.50',
  },
};

export const VIVIDNESS_TIERS_ORDERED: readonly VividnessTier[] = [
  'none',
  'faint',
  'small',
  'small_mod',
  'moderate',
  'mod_big',
  'imperfect_big',
  'typical_big',
  'premium_big',
  'century',
] as const;

export function formatTierLabel(tier: VividnessTier, locale: Locale): TierLabelInfo {
  const entry = TIER_MAP[tier];
  const localized = locale === 'zh' ? entry.zh : entry.en;
  return {
    label: localized.label,
    short: localized.short,
    range: entry.range,
  };
}

export function getTierColorVar(tier: VividnessTier): string {
  switch (tier) {
    case 'none':
    case 'faint':
      return 'var(--text-muted)';
    case 'small':
    case 'small_mod':
      return 'var(--accent-ochre)';
    case 'moderate':
    case 'mod_big':
      return 'var(--accent-amber)';
    case 'imperfect_big':
    case 'typical_big':
      return 'var(--accent-vermilion)';
    case 'premium_big':
    case 'century':
      return 'var(--accent-crimson)';
  }
}

export const AOD_GRADE_ROWS: ReadonlyArray<{ grade: AodGrade; range: string }> = [
  { grade: 'crystal', range: '0.00–0.10' },
  { grade: 'very_clear', range: '0.10–0.20' },
  { grade: 'clear', range: '0.20–0.35' },
  { grade: 'moderate', range: '0.35–0.55' },
  { grade: 'hazy', range: '0.55–0.80' },
  { grade: 'severe', range: '> 0.80' },
] as const;

const AOD_MAP: Record<AodGrade, { en: AodGradeInfo; zh: AodGradeInfo }> = {
  crystal: {
    en: {
      label: 'Crystal Clear',
      desc: 'Pristine air; pure deep crimson & magenta twilight with minimal attenuation.',
    },
    zh: {
      label: '极度通透',
      desc: '大气洁净极佳，霞光纯净饱满，深红与洋红色谱几乎无衰减。',
    },
  },
  very_clear: {
    en: {
      label: 'Very Clear',
      desc: 'High transparency; vibrant vermilion and molten gold across low elevations.',
    },
    zh: {
      label: '非常通透',
      desc: '高透明度空气，低仰角朱红与熔金色泽鲜明通透。',
    },
  },
  clear: {
    en: {
      label: 'Clear',
      desc: 'Good optical transmission; slight horizon softening without hurting mid/high cloud burns.',
    },
    zh: {
      label: '较通透',
      desc: '光路传输良好，仅贴近地平线处轻微柔化，不影响中高云大烧。',
    },
  },
  moderate: {
    en: {
      label: 'Moderate Haze',
      desc: 'Noticeable Mie extinction; raises optical horizon hₓ and trims low-cloud vividness.',
    },
    zh: {
      label: '轻度雾霾',
      desc: '米氏散射消光明显，抬升光学等效地平线 hₓ 并削弱低云鲜艳度。',
    },
  },
  hazy: {
    en: {
      label: 'Hazy',
      desc: 'Strong lower-troposphere attenuation; warm colors shift toward muted salmon or ochre.',
    },
    zh: {
      label: '中度灰霾',
      desc: '近地面消光显著，霞光亮度下降且色调趋于暗橙或灰红。',
    },
  },
  severe: {
    en: {
      label: 'Severe Haze',
      desc: 'Heavy aerosol extinction blocks grazing solar rays before they reach overhead clouds.',
    },
    zh: {
      label: '重度雾霾',
      desc: '重度气溶胶阻挡低仰角掠射光线，难以照亮头顶云层。',
    },
  },
};

export function formatAodGrade(grade: AodGrade, locale: Locale): AodGradeInfo {
  return locale === 'zh' ? AOD_MAP[grade].zh : AOD_MAP[grade].en;
}

export const CLOUD_GENERA_RANKED: readonly CloudGenusCode[] = [
  'As',
  'Cs',
  'Ac',
  'Ci',
  'Cb',
  'Sc',
  'Cu',
  'St',
  'Clear',
] as const;

const CLOUD_GENUS_MAP: Record<
  CloudGenusCode,
  { en: Omit<CloudGenusInfo, 'code'>; zh: Omit<CloudGenusInfo, 'code'> }
> = {
  As: {
    en: {
      name: 'Altostratus',
      opticalNote:
        'Premier mid-level canvas (3–6 km); continuous ice/mixed sheet yields sweeping crimson burns.',
    },
    zh: {
      name: '高层云',
      opticalNote: '顶级拍霞画布（3–6 km），均匀冰水混合云底可呈现辽阔无缝的漫天红霞。',
    },
  },
  Cs: {
    en: {
      name: 'Cirrostratus',
      opticalNote:
        'High ice-crystal veil (6–12 km); maximizes penetration (>450 km) with vivid twilight duration and halo potential.',
    },
    zh: {
      name: '卷层云',
      opticalNote: '高空冰晶薄幕（6–12 km），光路穿透极远（>450 km），持续时间长且易伴生冰晕。',
    },
  },
  Ac: {
    en: {
      name: 'Altocumulus',
      opticalNote:
        'Rippled mid-level billows (3–6 km); produces dramatic high-contrast vermilion fish-scale textures.',
    },
    zh: {
      name: '高积云',
      opticalNote: '中空鱼鳞波状云团（3–6 km），受光层次极富立体感，常见震撼红金波纹。',
    },
  },
  Ci: {
    en: {
      name: 'Cirrus',
      opticalNote:
        'High ice filaments (7–13 km); catches the deepest post-sunset rose and magenta alpenglow.',
    },
    zh: {
      name: '卷云',
      opticalNote: '高空纤维状冰晶云丝（7–13 km），最晚褪色，擅长演绎深玫红与紫红尾霞。',
    },
  },
  Cb: {
    en: {
      name: 'Cumulonimbus Anvil',
      opticalNote:
        'Storm outflow anvil (8–14 km); creates theatrical localized scarlet fire-skies, mammatus, and shafts.',
    },
    zh: {
      name: '积雨云砧',
      opticalNote: '强对流雷暴云砧（8–14 km），常在雨后放晴瞬间爆发戏剧性烈焰红霞与乳状云。',
    },
  },
  Sc: {
    en: {
      name: 'Stratocumulus',
      opticalNote:
        'Low cellular deck (1–2.5 km); narrow ray clearance, fires brightly only near horizon sunset/sunrise.',
    },
    zh: {
      name: '层积云',
      opticalNote: '低空团块云层（1–2.5 km），光路穿透较短，仅在贴近地平线时段出现短暂强烧。',
    },
  },
  Cu: {
    en: {
      name: 'Cumulus',
      opticalNote:
        'Convective low clouds (1–3 km); creates bright amber rim-lighting along sunlit vertical towers.',
    },
    zh: {
      name: '积云',
      opticalNote: '低空对流云朵（1–3 km），以金边勾勒与局部暖橙立面光影为主。',
    },
  },
  St: {
    en: {
      name: 'Stratus',
      opticalNote:
        'Low flat overcast (<1.5 km); typically blocks direct twilight unless broken sharply toward the sun.',
    },
    zh: {
      name: '层云',
      opticalNote: '贴地低阴云（<1.5 km），通常抑制霞光，唯有迎光远端裂开大缝隙方能泛红。',
    },
  },
  Clear: {
    en: {
      name: 'Clear Sky',
      opticalNote:
        'No cloud scattering surface; displays pure Rayleigh twilight gradient and Belt of Venus.',
    },
    zh: {
      name: '晴空无云',
      opticalNote: '缺乏云底散射画布，仅呈现纯净瑞利散射暮光带与维纳斯带。',
    },
  },
};

export function formatCloudGenus(genus: CloudGenusCode, locale: Locale): CloudGenusInfo {
  const entry = CLOUD_GENUS_MAP[genus];
  const localized = locale === 'zh' ? entry.zh : entry.en;
  return {
    code: genus,
    name: localized.name,
    opticalNote: localized.opticalNote,
  };
}

const PHENOMENON_TITLES: Record<OpticalPhenomenonId, { en: string; zh: string }> = {
  sun_pillar: { en: 'Sun Pillar', zh: '日柱' },
  ice_halo: { en: '22° Ice Halo', zh: '22° 冰晶晕' },
  crepuscular_rays: { en: 'Crepuscular Rays', zh: '丁达尔隙光' },
  mammatus: { en: 'Mammatus Clouds', zh: '乳状云' },
  iridescence: { en: 'Cloud Iridescence', zh: '虹彩云' },
  virga_rainbow: { en: 'Virga / Twilight Rainbow', zh: '幡状云虹' },
};

export function formatPhenomenonTitle(id: OpticalPhenomenonId, locale: Locale): string {
  return locale === 'zh' ? PHENOMENON_TITLES[id].zh : PHENOMENON_TITLES[id].en;
}

const UNCERTAINTY_MAP: Record<UncertaintyLevel, { en: string; zh: string }> = {
  low: { en: 'Low Uncertainty', zh: '低不确定性' },
  moderate: { en: 'Moderate Uncertainty', zh: '中等不确定性' },
  high: { en: 'High Uncertainty', zh: '高不确定性' },
};

export function formatUncertaintyLevel(level: UncertaintyLevel, locale: Locale): string {
  return locale === 'zh' ? UNCERTAINTY_MAP[level].zh : UNCERTAINTY_MAP[level].en;
}

export function formatEventKind(kind: EventKind, locale: Locale): string {
  if (locale === 'zh') {
    return kind === 'sunrise' ? '日出' : '日落';
  }
  return kind === 'sunrise' ? 'Sunrise' : 'Sunset';
}

export function formatCloudPhase(
  phase: 'ice' | 'mixed' | 'liquid' | 'clear',
  locale: Locale,
): string {
  if (locale === 'zh') {
    switch (phase) {
      case 'ice':
        return '冰晶相';
      case 'mixed':
        return '冰水混合';
      case 'liquid':
        return '液态水滴';
      case 'clear':
        return '晴空';
    }
  }
  switch (phase) {
    case 'ice':
      return 'Ice Phase';
    case 'mixed':
      return 'Mixed Phase';
    case 'liquid':
      return 'Liquid Phase';
    case 'clear':
      return 'Clear';
  }
}

const EN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatDayLabel(dayIndex: 0 | 1 | 2, dateISO: string, locale: Locale): string {
  const parts = dateISO.split('-');
  const monthNum = parts.length >= 2 ? Number.parseInt(parts[1], 10) : NaN;
  const dayNum = parts.length >= 3 ? Number.parseInt(parts[2], 10) : NaN;
  const validDate =
    Number.isFinite(monthNum) &&
    Number.isFinite(dayNum) &&
    monthNum >= 1 &&
    monthNum <= 12 &&
    dayNum >= 1 &&
    dayNum <= 31;

  if (locale === 'zh') {
    const prefix = dayIndex === 0 ? '今天' : dayIndex === 1 ? '明天' : '后天';
    if (!validDate) return prefix;
    return `${prefix} · ${monthNum}/${dayNum}`;
  }

  const prefix = dayIndex === 0 ? 'Today' : dayIndex === 1 ? 'Tmrw' : '+2d';
  if (!validDate) return prefix;
  return `${prefix} · ${EN_MONTHS[monthNum - 1]} ${dayNum}`;
}

export function formatShortDateLabel(dateISO: string, locale: Locale): string {
  const parts = dateISO.split('-');
  const monthNum = parts.length >= 2 ? Number.parseInt(parts[1], 10) : NaN;
  const dayNum = parts.length >= 3 ? Number.parseInt(parts[2], 10) : NaN;
  const validDate =
    Number.isFinite(monthNum) &&
    Number.isFinite(dayNum) &&
    monthNum >= 1 &&
    monthNum <= 12 &&
    dayNum >= 1 &&
    dayNum <= 31;

  if (!validDate) return dateISO;
  if (locale === 'zh') {
    return `${monthNum}/${dayNum}`;
  }
  return `${EN_MONTHS[monthNum - 1]} ${dayNum}`;
}

const REFRESH_SLOT_LABELS: Record<RefreshSlotId, { en: string; zh: string }> = {
  late_night: { en: '01:00 JST · Late Night', zh: '01:00 JST · 深夜档' },
  before_sunrise: { en: '04:30 JST · Pre-Sunrise', zh: '04:30 JST · 日出前' },
  morning: { en: '09:00 JST · Morning', zh: '09:00 JST · 上午档' },
  afternoon: { en: '13:30 JST · Afternoon', zh: '13:30 JST · 午后档' },
  before_sunset: { en: '15:30 JST · Pre-Sunset', zh: '15:30 JST · 日落前' },
};

export function formatRefreshSlotLabel(slotId: RefreshSlotId, locale: Locale): string {
  const entry = REFRESH_SLOT_LABELS[slotId];
  return locale === 'zh' ? entry.zh : entry.en;
}

export function formatForecastSource(source: ForecastSource, locale: Locale): string {
  const t = getStrings(locale);
  switch (source) {
    case 'snapshot':
      return t.source.snapshotLabel;
    case 'cached_live':
      return t.source.cachedLiveLabel;
    case 'live_lite':
      return t.source.liveLiteLabel;
    case 'live':
      return t.source.liveLabel;
    case 'regional_proxy':
      return t.source.proxyLabel;
  }
}

export function formatProxyStationName(
  proxy: ProxyReferenceInfo,
  locale: Locale,
): string {
  if (locale === 'zh' && proxy.cityNameZh) {
    return proxy.cityNameZh;
  }
  return proxy.cityName;
}

export function formatProxyExplanation(
  proxy: ProxyReferenceInfo,
  locale: Locale,
): string {
  const city = formatProxyStationName(proxy, locale);
  const km = Math.max(1, Math.round(proxy.distanceKm));
  if (locale === 'zh') {
    return `大气云层与气溶胶廓线引用邻近预载站点「${city}」(约 ${km} km)，本地日出日落时刻与太阳方位角已按当前精确坐标独立计算。`;
  }
  return `Atmospheric cloud & aerosol columns are sourced from nearby preloaded station ${city} (~${km} km), while local sunrise/sunset clocks and solar azimuth are computed for your exact coordinates.`;
}

export function formatLocationDisplayName(
  loc: { name: string; nameZh?: string },
  locale: Locale,
): string {
  if (locale === 'zh' && loc.nameZh) {
    return loc.nameZh;
  }
  return loc.name;
}
