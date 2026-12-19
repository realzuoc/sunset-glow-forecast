import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  EventForecast,
  FullForecastBundle,
  Locale,
  LocationPoint,
  PublicAccessPolicy,
  SnapshotManifest,
  WeatherModel,
  WindyPickerTelemetry,
} from './engine/types';
import {
  formatLocationDisplayName,
  formatRefreshSlotLabel,
  getStrings,
} from './i18n/translations';
import { DEFAULT_WINDY_API_KEY, PRESET_LOCATIONS } from './services/presets';
import { findNearestPreloadedCity } from './services/japanCities';
import { fetchSnapshotManifest } from './services/snapshotService';
import {
  checkPublicLiveAccess,
  isAdminSessionActive,
  readPublicAccessPolicy,
  recordLiveApiUsage,
  savePublicAccessPolicy,
  setAdminSession,
} from './services/accessControl';
import type { RateLimitStatus } from './services/accessControl';
import {
  clearForecastCache,
  fetchFullForecast,
  reverseLabelLocation,
  searchLocations,
} from './services/weatherApi';
import { HeaderBar } from './components/HeaderBar';
import { ForecastStrip } from './components/ForecastStrip';
import { WindyMap } from './components/WindyMap';
import { ForecastDossier } from './components/ForecastDossier';
import { MethodologyModal } from './components/MethodologyModal';
import { AdminConsoleModal } from './components/AdminConsoleModal';
import { AtmosphericCrossSection } from './components/charts/AtmosphericCrossSection';
import { GlowTimelineChart } from './components/charts/GlowTimelineChart';
import { VerticalSoundingPanel } from './components/charts/VerticalSoundingPanel';
import { RayPathTable } from './components/charts/RayPathTable';

const STORAGE_KEYS = {
  locale: 'rosysky_locale_v1',
  model: 'rosysky_model_v1',
  windyKey: 'rosysky_windy_key_v1',
  location: 'rosysky_location_v2',
} as const;

class RateLimitBlockError extends Error {
  status: RateLimitStatus;
  constructor(status: RateLimitStatus) {
    super('Public live API rate limit active');
    this.name = 'RateLimitBlockError';
    this.status = status;
  }
}

function readInitialLocale(): Locale {
  try {
    const params = new URLSearchParams(window.location.search);
    const paramLang = params.get('lang');
    if (paramLang === 'en' || paramLang === 'zh') return paramLang;
    const saved = window.localStorage.getItem(STORAGE_KEYS.locale);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // ignore storage errors
  }
  return 'en';
}

function readInitialModel(): WeatherModel {
  try {
    const params = new URLSearchParams(window.location.search);
    const paramModel = params.get('model');
    if (paramModel === 'gfs' || paramModel === 'ecmwf') return paramModel;
    const saved = window.localStorage.getItem(STORAGE_KEYS.model);
    if (saved === 'gfs' || saved === 'ecmwf') return saved;
  } catch {
    // ignore storage errors
  }
  return 'gfs';
}

function readInitialWindyKey(): string {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEYS.windyKey)?.trim();
    if (saved) return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WINDY_API_KEY;
}

function enrichWithCatalogMatch(loc: LocationPoint): LocationPoint {
  if (loc.slug && loc.isPreloaded) return loc;
  const near = findNearestPreloadedCity(loc.lat, loc.lon, 15);
  if (near) {
    return {
      ...near,
      name: loc.name || near.name,
      nameZh: loc.nameZh ?? near.nameZh,
    };
  }
  return loc;
}

function readInitialLocation(): LocationPoint {
  try {
    const params = new URLSearchParams(window.location.search);
    const latStr = params.get('lat');
    const lonStr = params.get('lon');
    if (latStr !== null && lonStr !== null) {
      const lat = Number.parseFloat(latStr);
      const lon = Number.parseFloat(lonStr);
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= -90 &&
        lat <= 90 &&
        lon >= -180 &&
        lon <= 180
      ) {
        const name = params.get('name')?.trim();
        const base = name ? { name, nameZh: name, lat, lon } : reverseLabelLocation(lat, lon);
        return enrichWithCatalogMatch(base);
      }
    }

    const saved = window.localStorage.getItem(STORAGE_KEYS.location);
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<LocationPoint>;
      if (
        typeof parsed.lat === 'number' &&
        typeof parsed.lon === 'number' &&
        typeof parsed.name === 'string'
      ) {
        return enrichWithCatalogMatch({
          slug: parsed.slug,
          name: parsed.name,
          nameZh: parsed.nameZh,
          nameJa: parsed.nameJa,
          region: parsed.region,
          admin: parsed.admin,
          country: parsed.country,
          lat: parsed.lat,
          lon: parsed.lon,
          elevationM: parsed.elevationM,
          timezone: parsed.timezone,
          isPreloaded: parsed.isPreloaded,
        });
      }
    }
  } catch {
    // ignore malformed storage/URL params
  }
  // Japan-first default: Tokyo
  return PRESET_LOCATIONS[0];
}

function pickDefaultEventId(events: EventForecast[]): string {
  if (events.length === 0) return '';
  const nowMs = Date.now();
  const upcoming = events.find(
    (ev) => ev.geometry.eventTimestampMs >= nowMs - 45 * 60_000,
  );
  return upcoming?.id ?? events[0].id;
}

function makeRequestKey(
  lat: number,
  lon: number,
  model: WeatherModel,
  nonce: number,
  forceLive: boolean,
): string {
  return `${lat.toFixed(4)}|${lon.toFixed(4)}|${model}|${nonce}|${forceLive ? '1' : '0'}`;
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(readInitialLocale);
  const [activeModel, setActiveModel] = useState<WeatherModel>(readInitialModel);
  const [windyApiKey, setWindyApiKey] = useState<string>(readInitialWindyKey);
  const [location, setLocation] = useState<LocationPoint>(readInitialLocation);

  const [isAdmin, setIsAdmin] = useState<boolean>(isAdminSessionActive);
  const [accessPolicy, setAccessPolicy] = useState<PublicAccessPolicy>(
    readPublicAccessPolicy,
  );
  const [manifest, setManifest] = useState<SnapshotManifest | null>(null);

  const [reloadState, setReloadState] = useState<{ nonce: number; forceLive: boolean }>({
    nonce: 0,
    forceLive: false,
  });

  const [bundle, setBundle] = useState<FullForecastBundle | null>(null);
  const [settledKey, setSettledKey] = useState<string>('');
  const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
  const [rateLimitBlock, setRateLimitBlock] = useState<{
    key: string;
    status: RateLimitStatus;
  } | null>(null);

  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [scrubberState, setScrubberState] = useState<{
    eventKey: string;
    min: number;
  } | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [pickerTelemetry, setPickerTelemetry] =
    useState<WindyPickerTelemetry | null>(null);
  const [methodologyOpen, setMethodologyOpen] = useState<boolean>(false);
  const [adminOpen, setAdminOpen] = useState<boolean>(false);

  const t = getStrings(locale);
  const currentRequestKey = makeRequestKey(
    location.lat,
    location.lon,
    activeModel,
    reloadState.nonce,
    reloadState.forceLive,
  );
  const loading = settledKey !== currentRequestKey;
  const errorMessage =
    errorState && errorState.key === currentRequestKey ? errorState.message : null;
  const activeRateLimit =
    rateLimitBlock && rateLimitBlock.key === currentRequestKey
      ? rateLimitBlock.status
      : null;

  // Load preloaded snapshot manifest once on mount
  useEffect(() => {
    let cancelled = false;
    void fetchSnapshotManifest().then((m) => {
      if (!cancelled) setManifest(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist user preferences & keep URL bookmarkable
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.locale, locale);
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    } catch {
      // ignore
    }
  }, [locale]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.model, activeModel);
    } catch {
      // ignore
    }
  }, [activeModel]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.location, JSON.stringify(location));
      const url = new URL(window.location.href);
      url.searchParams.set('lat', location.lat.toFixed(4));
      url.searchParams.set('lon', location.lon.toFixed(4));
      url.searchParams.set('model', activeModel);
      if (location.name) {
        url.searchParams.set('name', location.name);
      }
      window.history.replaceState(null, '', url.toString());
    } catch {
      // ignore
    }
  }, [location, activeModel]);

  // Preload-first forecast loader with public rate-limit protection for live custom fallbacks
  useEffect(() => {
    let cancelled = false;
    const reqKey = makeRequestKey(
      location.lat,
      location.lon,
      activeModel,
      reloadState.nonce,
      reloadState.forceLive,
    );

    void fetchFullForecast(location, activeModel, true, {
      forceLive: reloadState.forceLive,
      beforeLiveFetch: () => {
        const status = checkPublicLiveAccess(isAdmin, accessPolicy);
        if (!status.allowed) {
          throw new RateLimitBlockError(status);
        }
      },
      onLiveFetchComplete: () => {
        recordLiveApiUsage();
      },
    })
      .then((result) => {
        if (cancelled) return;
        setBundle(result);
        setErrorState(null);
        setRateLimitBlock(null);
        setSettledKey(reqKey);
        setSelectedEventId((prevId) => {
          const matching = result.events.find((ev) => ev.id === prevId);
          return matching ? matching.id : pickDefaultEventId(result.events);
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof RateLimitBlockError) {
          setRateLimitBlock({ key: reqKey, status: err.status });
          setErrorState(null);
          setSettledKey(reqKey);
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : 'Failed to load atmospheric forecast data. Please retry.';
        setErrorState({ key: reqKey, message: msg });
        setRateLimitBlock(null);
        setSettledKey(reqKey);
      });

    return () => {
      cancelled = true;
    };
  }, [location, activeModel, reloadState, isAdmin, accessPolicy]);

  const displayLocation: LocationPoint = useMemo(() => {
    if (
      bundle &&
      Math.abs(bundle.location.lat - location.lat) < 0.18 &&
      Math.abs(bundle.location.lon - location.lon) < 0.18
    ) {
      return {
        ...location,
        elevationM: bundle.location.elevationM ?? location.elevationM,
        timezone: bundle.timezone ?? location.timezone,
      };
    }
    return location;
  }, [bundle, location]);

  const events = useMemo(() => bundle?.events ?? [], [bundle]);
  const alternateEvents = bundle?.alternateModelEvents;

  const activeEvent: EventForecast | null = useMemo(() => {
    if (events.length === 0) return null;
    return events.find((ev) => ev.id === selectedEventId) ?? events[0];
  }, [events, selectedEventId]);

  const activeAlternateEvent: EventForecast | null = useMemo(() => {
    if (!activeEvent || !alternateEvents) return null;
    return (
      alternateEvents.find((ev) => ev.id === activeEvent.id) ??
      alternateEvents.find(
        (ev) =>
          ev.geometry.dayIndex === activeEvent.geometry.dayIndex &&
          ev.geometry.kind === activeEvent.geometry.kind,
      ) ??
      null
    );
  }, [activeEvent, alternateEvents]);

  const activeEventKey = activeEvent
    ? `${activeEvent.id}|${activeEvent.model}|${bundle?.generatedAtMs ?? 0}`
    : '';

  const selectedTwilightMin =
    scrubberState && scrubberState.eventKey === activeEventKey
      ? scrubberState.min
      : (activeEvent?.peakPoint.twilightMin ?? 8);

  // Animated parabolic solar ray playback loop
  useEffect(() => {
    if (!isPlaying || !activeEventKey) return;
    const peakMin = activeEvent?.peakPoint.twilightMin ?? 8;
    const timer = window.setInterval(() => {
      setScrubberState((prev) => {
        const cur = prev && prev.eventKey === activeEventKey ? prev.min : peakMin;
        return {
          eventKey: activeEventKey,
          min: cur >= 35 ? -5 : cur + 1,
        };
      });
    }, 320);
    return () => window.clearInterval(timer);
  }, [isPlaying, activeEventKey, activeEvent?.peakPoint.twilightMin]);

  const handleSelectLocation = useCallback((loc: LocationPoint) => {
    setPickerTelemetry(null);
    setIsPlaying(false);
    setReloadState((prev) => ({ nonce: prev.nonce, forceLive: false }));
    setLocation(enrichWithCatalogMatch(loc));
  }, []);

  const handleMapClickLocation = useCallback((lat: number, lon: number) => {
    setPickerTelemetry(null);
    setIsPlaying(false);
    setReloadState((prev) => ({ nonce: prev.nonce, forceLive: false }));
    const near = findNearestPreloadedCity(lat, lon, 18);
    if (near) {
      setLocation(near);
    } else {
      setLocation(reverseLabelLocation(lat, lon));
    }
  }, []);

  const handleSelectEvent = useCallback((eventId: string) => {
    setIsPlaying(false);
    setSelectedEventId(eventId);
  }, []);

  const handleUpdateWindyKey = useCallback((key: string) => {
    const trimmed = key.trim();
    const resolved = trimmed || DEFAULT_WINDY_API_KEY;
    setWindyApiKey(resolved);
    try {
      if (trimmed) {
        window.localStorage.setItem(STORAGE_KEYS.windyKey, trimmed);
      } else {
        window.localStorage.removeItem(STORAGE_KEYS.windyKey);
      }
    } catch {
      // ignore
    }
  }, []);

  const handleUpdatePolicy = useCallback((nextPolicy: PublicAccessPolicy) => {
    savePublicAccessPolicy(nextPolicy);
    setAccessPolicy(nextPolicy);
  }, []);

  const handleAdminLoginSuccess = useCallback(() => {
    setAdminSession(true);
    setIsAdmin(true);
  }, []);

  const handleAdminLogout = useCallback(() => {
    setAdminSession(false);
    setIsAdmin(false);
    setAdminOpen(false);
  }, []);

  const handleForceLiveRefresh = useCallback(() => {
    clearForecastCache();
    setReloadState((prev) => ({ nonce: prev.nonce + 1, forceLive: true }));
  }, []);

  const handleClearAllCaches = useCallback(() => {
    clearForecastCache();
    void fetchSnapshotManifest(true).then((m) => setManifest(m));
    setReloadState((prev) => ({ nonce: prev.nonce + 1, forceLive: false }));
  }, []);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => !prev);
  }, []);

  const handleScrubTwilightMin = useCallback(
    (min: number) => {
      setIsPlaying(false);
      if (!activeEventKey) return;
      setScrubberState({ eventKey: activeEventKey, min });
    },
    [activeEventKey],
  );

  const handleRetry = useCallback(() => {
    setReloadState((prev) => ({ nonce: prev.nonce + 1, forceLive: prev.forceLive }));
  }, []);

  const snapshotSlotLabel = useMemo(() => {
    const slotId = bundle?.snapshotSlotId ?? manifest?.slotId;
    if (!slotId) return undefined;
    return formatRefreshSlotLabel(slotId, locale);
  }, [bundle?.snapshotSlotId, manifest?.slotId, locale]);

  const updatedLabel = useMemo(() => {
    if (!bundle) return '';
    try {
      const date = new Date(bundle.generatedAtMs);
      return date.toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      return '';
    }
  }, [bundle, locale]);

  return (
    <div className="app-shell">
      <HeaderBar
        location={displayLocation}
        activeModel={activeModel}
        locale={locale}
        loading={loading}
        presets={PRESET_LOCATIONS}
        isAdmin={isAdmin}
        forecastSource={bundle?.source}
        snapshotSlotLabel={snapshotSlotLabel}
        onSelectLocation={handleSelectLocation}
        onChangeModel={setActiveModel}
        onChangeLocale={setLocale}
        onOpenMethodology={() => setMethodologyOpen(true)}
        onOpenAdmin={() => setAdminOpen(true)}
        onSearchLocations={searchLocations}
      />

      <main className="app-main">
        <div
          className="app-container"
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
        >
          {/* Public Live Rate-Limit Notice with Instant Preloaded Japan Shortcuts */}
          {activeRateLimit && (
            <div className="rate-limit-banner" role="alert" id="rate-limit-banner">
              <div className="rate-limit-banner-head">
                <span className="rate-limit-banner-title">
                  <ShieldAlert size={16} />
                  {activeRateLimit.reason === 'disabled'
                    ? t.rateLimit.disabledTitle
                    : activeRateLimit.reason === 'quota'
                      ? t.rateLimit.quotaTitle
                      : t.rateLimit.cooldownTitle}
                </span>
                <span className="rate-limit-banner-meta mono">
                  {activeRateLimit.usedLastHour}/{activeRateLimit.hourlyLimit}{' '}
                  {locale === 'zh' ? '次/小时' : 'live/hr'}
                </span>
              </div>
              <p className="rate-limit-banner-body">
                {activeRateLimit.reason === 'disabled'
                  ? t.rateLimit.disabledMessage
                  : activeRateLimit.reason === 'quota'
                    ? `${t.rateLimit.quotaMessage} (${t.rateLimit.retryInPrefix} ${Math.max(1, activeRateLimit.retryAfterSec)} ${t.rateLimit.secondsUnit})`
                    : `${t.rateLimit.cooldownMessage} (${t.rateLimit.retryInPrefix} ${Math.max(1, activeRateLimit.retryAfterSec)} ${t.rateLimit.secondsUnit})`}
              </p>
              <div className="rate-limit-banner-actions">
                <span className="rate-limit-shortcuts-label">
                  {t.rateLimit.preloadedHint}
                </span>
                {PRESET_LOCATIONS.slice(0, 6).map((preset) => (
                  <button
                    key={preset.slug ?? preset.name}
                    type="button"
                    className="obs-preset-btn"
                    onClick={() => handleSelectLocation(preset)}
                  >
                    {formatLocationDisplayName(preset, locale)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="status-banner" role="alert" id="forecast-error-banner">
              <span>{errorMessage}</span>
              <button
                type="button"
                id="forecast-retry-btn"
                onClick={handleRetry}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-default)',
                  background: 'var(--bg-elevated)',
                  fontSize: '0.8125rem',
                }}
              >
                <RefreshCw size={14} />
                {locale === 'zh' ? '重新加载' : 'Retry'}
              </button>
            </div>
          )}

          {/* 3-Day / 6-Event Sunrise & Sunset Forecast Strip */}
          <ForecastStrip
            events={events}
            alternateEvents={alternateEvents}
            selectedEventId={activeEvent?.id ?? selectedEventId}
            locale={locale}
            loading={loading && events.length === 0}
            onSelectEvent={handleSelectEvent}
          />

          {/* Primary Split Workspace: Interactive Windy Map + Forecast Dossier */}
          <section className="workspace-split" aria-label={t.workspace.mapTitle}>
            <div className="observatory-panel" style={{ overflow: 'hidden' }}>
              <WindyMap
                location={displayLocation}
                event={activeEvent}
                locale={locale}
                windyApiKey={windyApiKey}
                selectedTwilightMin={selectedTwilightMin}
                onSelectLocation={handleMapClickLocation}
                onPickerUpdate={setPickerTelemetry}
              />
            </div>

            <ForecastDossier
              event={activeEvent}
              alternateEvent={activeAlternateEvent}
              locale={locale}
              pickerTelemetry={pickerTelemetry}
              source={bundle?.source}
              snapshotSlotLabel={snapshotSlotLabel}
              generatedAtMs={bundle?.generatedAtMs}
              onOpenMethodology={() => setMethodologyOpen(true)}
            />
          </section>

          {/* Deep Atmospheric Analysis Lab */}
          {activeEvent && (
            <section className="analysis-lab" aria-label={t.workspace.analysisTitle}>
              <div className="analysis-lab-header">
                <div>
                  <div className="section-eyebrow">
                    {locale === 'zh'
                      ? '大气辐射传输与光路剖面分析'
                      : 'Atmospheric Radiative Transfer & Ray-Path Lab'}
                  </div>
                  <h2 className="section-heading">{t.workspace.analysisTitle}</h2>
                </div>
                <p className="section-subtitle">
                  {t.workspace.analysisSubtitle}
                  {updatedLabel && (
                    <span
                      className="mono"
                      style={{ marginLeft: '12px', color: 'var(--text-muted)' }}
                    >
                      {locale === 'zh' ? `快照更新 ${updatedLabel}` : `Snapshot ${updatedLabel}`}
                    </span>
                  )}
                </p>
              </div>

              {/* 1. Interactive 2D Atmospheric Cross-Section (-100 to +650 km x 0-18 km) */}
              <AtmosphericCrossSection
                event={activeEvent}
                locale={locale}
                selectedTwilightMin={selectedTwilightMin}
                onSelectTwilightMin={handleScrubTwilightMin}
                isPlaying={isPlaying}
                onTogglePlay={handleTogglePlay}
              />

              {/* 2. Glow Intensity & Simulated sRGB Timeline */}
              <GlowTimelineChart
                event={activeEvent}
                locale={locale}
                selectedTwilightMin={selectedTwilightMin}
                onSelectTwilightMin={handleScrubTwilightMin}
              />

              {/* 3. Local Vertical Sounding + 550nm Aerosol Extinction Profile */}
              <VerticalSoundingPanel event={activeEvent} locale={locale} />

              {/* 4. 16-Point Azimuth Ray-Path Telemetry & GFS vs ECMWF Comparison */}
              <RayPathTable
                event={activeEvent}
                allEvents={events}
                alternateEvents={alternateEvents}
                locale={locale}
                onSelectEventId={handleSelectEvent}
              />
            </section>
          )}
        </div>
      </main>

      <footer className="app-footer">
        <div className="app-container app-footer-inner">
          <div>
            <strong>RosySky · 霞光观测台</strong> —{' '}
            {locale === 'zh'
              ? '日本主要城市每日 5 次定时预载刷新（01:00 / 04:30 / 09:00 / 13:30 / 15:30 JST）· 基于地球曲率光路追踪与 CAMS 气溶胶模型'
              : 'Scheduled 5×/day preloaded forecasts for Japan major cities (01:00 / 04:30 / 09:00 / 13:30 / 15:30 JST) · Earth-curvature ray tracing & CAMS AOD'}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'center' }}>
            <span>
              {locale === 'zh' ? '物理方法论参考：' : 'Physics basis: '}
              <a
                href="https://www.sunsetbot.top/halo/category/huo-shao-yun/"
                target="_blank"
                rel="noreferrer"
              >
                SunsetBot Tutorial
              </a>
            </span>
            <span>
              {locale === 'zh' ? '气象与地图：' : 'Data & Map: '}
              <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
                Open-Meteo (GFS / ECMWF / CAMS)
              </a>
              {' · '}
              <a href="https://api.windy.com/" target="_blank" rel="noreferrer">
                Windy Map API
              </a>
            </span>
            <button
              type="button"
              onClick={() => setMethodologyOpen(true)}
              style={{
                color: 'var(--accent-amber)',
                textDecoration: 'underline',
                textUnderlineOffset: '3px',
              }}
            >
              {t.header.methodologyLabel}
            </button>
          </div>
        </div>
      </footer>

      <MethodologyModal
        open={methodologyOpen}
        locale={locale}
        onClose={() => setMethodologyOpen(false)}
      />

      <AdminConsoleModal
        open={adminOpen}
        isAdmin={isAdmin}
        locale={locale}
        location={displayLocation}
        bundle={bundle}
        manifest={manifest}
        windyApiKey={windyApiKey}
        policy={accessPolicy}
        onClose={() => setAdminOpen(false)}
        onLoginSuccess={handleAdminLoginSuccess}
        onLogout={handleAdminLogout}
        onUpdateWindyKey={handleUpdateWindyKey}
        onUpdatePolicy={handleUpdatePolicy}
        onForceLiveRefresh={handleForceLiveRefresh}
        onClearAllCaches={handleClearAllCaches}
      />
    </div>
  );
}
