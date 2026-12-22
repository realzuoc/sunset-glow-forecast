import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compass, RefreshCw, ShieldAlert, Sunrise, Sunset } from 'lucide-react';
import type {
  EventForecast,
  FullForecastBundle,
  Locale,
  LocationPoint,
  PublicAccessPolicy,
  SnapshotManifest,
  SolarEventGeometry,
  WeatherModel,
  WindyPickerTelemetry,
} from './engine/types';
import {
  formatDayLabel,
  formatLocationDisplayName,
  formatRefreshSlotLabel,
  getStrings,
} from './i18n/translations';
import { DEFAULT_WINDY_API_KEY, PRESET_LOCATIONS } from './services/presets';
import { findNearestPreloadedCity } from './services/japanCities';
import { watchForecastWindow } from './services/forecastClock';
import { getActiveSlotStartMs } from './services/refreshSchedule';
import {
  buildAstronomicalFallbackGeometries,
  fetchSnapshotManifest,
  prepareForecastEvents,
  tryLoadPreloadedForecast,
  tryLoadRegionalProxyForecast,
} from './services/snapshotService';
import {
  checkPublicLiveAccess,
  clearCustomCitySearches,
  getCustomCitySearches,
  normalizePolicy,
  readPublicAccessPolicy,
  recordCustomCitySearch,
  recordLiveApiUsage,
  savePublicAccessPolicy,
} from './services/accessControl';
import type { CustomCitySearchRecord, RateLimitStatus } from './services/accessControl';
import {
  fetchPublishedAccessPolicy,
  ServerPolicyBlockError,
} from './services/sharedCacheClient';
import { onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isOwnerAdminUser,
  OperationType,
  signInWithGooglePopup,
} from './firebase';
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

interface ReloadState {
  nonce: number;
  forceLive: boolean;
  requestFullModels: boolean;
  explicitLiveAttempt: boolean;
}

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
  // Use the station for weather while preserving the requested point and label.
  const near = findNearestPreloadedCity(loc.lat, loc.lon);
  return {
    ...loc,
    slug: near?.slug,
    isPreloaded: Boolean(near),
    timezone: loc.timezone ?? near?.timezone,
  };
}

function advanceVisibleDates(
  bundle: FullForecastBundle | null,
  nowMs: number,
): FullForecastBundle | null {
  if (!bundle) return null;
  const { location, timezone, utcOffsetSeconds } = bundle;
  const shift = (list: EventForecast[]) =>
    prepareForecastEvents(list, location, timezone, utcOffsetSeconds, false, nowMs);
  const events = shift(bundle.events);
  return events.length ? {
    ...bundle,
    events,
    alternateModelEvents: bundle.alternateModelEvents && shift(bundle.alternateModelEvents),
  } : null;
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
  reload: ReloadState,
): string {
  return `${lat.toFixed(4)}|${lon.toFixed(4)}|${model}|${reload.nonce}|${reload.forceLive ? '1' : '0'}|${reload.requestFullModels ? '1' : '0'}`;
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(readInitialLocale);
  const [activeModel, setActiveModel] = useState<WeatherModel>(readInitialModel);
  const [windyApiKey, setWindyApiKey] = useState<string>(readInitialWindyKey);
  const [location, setLocation] = useState<LocationPoint>(readInitialLocation);

  const [authUser, setAuthUser] = useState<User | null>(null);
  const isAdmin = isOwnerAdminUser(authUser);
  const [savedLocations, setSavedLocations] = useState<Array<LocationPoint & { savedDocId?: string }>>([]);
  const [savingSpot, setSavingSpot] = useState<boolean>(false);
  const savingSpotLockRef = useRef<boolean>(false);
  const [accessPolicy, setAccessPolicy] = useState<PublicAccessPolicy>(
    readPublicAccessPolicy,
  );
  const [manifest, setManifest] = useState<SnapshotManifest | null>(null);
  const [customSearches, setCustomSearches] = useState<CustomCitySearchRecord[]>(
    getCustomCitySearches,
  );

  useEffect(() => {
    let cancelled = false;
    void fetchPublishedAccessPolicy().then((remote) => {
      if (!cancelled && remote) {
        const normalized = normalizePolicy(remote);
        savePublicAccessPolicy(normalized);
        setAccessPolicy(normalized);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubs: Unsubscribe[] = [];
    const cleanup = () => {
      while (unsubs.length > 0) {
        unsubs.pop()?.();
      }
    };
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      cleanup();
      setAuthUser(user);
      if (!user) {
        setSavedLocations([]);
        setCustomSearches(getCustomCitySearches());
        return;
      }

      const savedQuery = query(
        collection(db, 'saved_locations'),
        where('ownerId', '==', user.uid),
        limit(50),
      );
      unsubs.push(
        onSnapshot(
          savedQuery,
          (snap) => {
            const list: Array<LocationPoint & { savedDocId?: string }> = snap.docs
              .map((d) => {
                const data = d.data();
                return {
                  savedDocId: d.id,
                  name: String(data.name ?? ''),
                  ...(typeof data.nameZh === 'string' && data.nameZh
                    ? { nameZh: data.nameZh }
                    : {}),
                  ...(typeof data.country === 'string' && data.country
                    ? { country: data.country }
                    : {}),
                  lat: Number(data.lat),
                  lon: Number(data.lon),
                };
              })
              .filter(
                (loc) =>
                  loc.name.length > 0 &&
                  Number.isFinite(loc.lat) &&
                  Number.isFinite(loc.lon),
              );
            setSavedLocations(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'saved_locations'),
        ),
      );

      if (isOwnerAdminUser(user)) {
        unsubs.push(
          onSnapshot(
            doc(db, 'app_config', 'access_policy'),
            (snap) => {
              if (snap.exists()) {
                const normalized = normalizePolicy(
                  snap.data() as Partial<PublicAccessPolicy>,
                );
                savePublicAccessPolicy(normalized);
                setAccessPolicy(normalized);
              }
            },
            (err) =>
              handleFirestoreError(err, OperationType.GET, 'app_config/access_policy'),
          ),
        );

        const telemetryQuery = query(
          collection(db, 'search_telemetry'),
          orderBy('lastSearchedAtMs', 'desc'),
          limit(20),
        );
        unsubs.push(
          onSnapshot(
            telemetryQuery,
            (snap) => {
              const rows: CustomCitySearchRecord[] = snap.docs.map((d) => {
                const data = d.data();
                return {
                  id: d.id,
                  name: String(data.name ?? ''),
                  ...(typeof data.nameZh === 'string' && data.nameZh
                    ? { nameZh: data.nameZh }
                    : {}),
                  ...(typeof data.country === 'string' && data.country
                    ? { country: data.country }
                    : {}),
                  lat: Number(data.lat),
                  lon: Number(data.lon),
                  count: Number(data.count ?? 1),
                  lastSearchedAtMs: Number(data.lastSearchedAtMs ?? Date.now()),
                  lastSource:
                    data.lastSource === 'snapshot' ||
                    data.lastSource === 'live' ||
                    data.lastSource === 'live_lite' ||
                    data.lastSource === 'cached_live' ||
                    data.lastSource === 'regional_proxy'
                      ? data.lastSource
                      : 'live_lite',
                };
              });
              setCustomSearches(rows);
            },
            (err) =>
              handleFirestoreError(err, OperationType.LIST, 'search_telemetry'),
          ),
        );
      }
    });

    return () => {
      cleanup();
      unsubAuth();
    };
  }, []);

  const [reloadState, setReloadState] = useState<ReloadState>({
    nonce: 0,
    forceLive: false,
    requestFullModels: false,
    explicitLiveAttempt: false,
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
    reloadState,
  );
  const loading = settledKey !== currentRequestKey;
  const errorMessage =
    errorState && errorState.key === currentRequestKey ? errorState.message : null;
  const activeRateLimit =
    rateLimitBlock && rateLimitBlock.key === currentRequestKey
      ? rateLimitBlock.status
      : null;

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

  // 4-Tier Progressive Forecast Loader:
  // 1. Preloaded snapshot (<=25 km) -> 0 API calls
  // 2. Slot-aligned browser cache -> 0 API calls
  // 3. Lightweight single-model on-demand live fetch (13 coords, auto 5-coord micro-ray 429 retry)
  //    or full dual-model fetch for Admin / explicit Compare Model click
  // 4. Automatic Regional Proxy fallback (<=120 km with exact local solar geometry)
  //    or Astronomical + Live Windy Clouds fallback if >120 km and blocked/offline
  useEffect(() => {
    let cancelled = false;
    const reqKey = makeRequestKey(
      location.lat,
      location.lon,
      activeModel,
      reloadState,
    );
    const useLightweightLive = !isAdmin && !reloadState.requestFullModels;

    const loadForecast = async () => {
      try {
        const result = await fetchFullForecast(
          location,
          activeModel,
          !useLightweightLive,
          {
            forceLive: reloadState.forceLive,
            lightweight: useLightweightLive,
            beforeLiveFetch: () => {
              const status = checkPublicLiveAccess(isAdmin, accessPolicy);
              if (!status.allowed) {
                throw new RateLimitBlockError(status);
              }
            },
            onLiveFetchComplete: () => {
              recordLiveApiUsage();
            },
          },
        );
        if (cancelled) return;
        if (result.source && result.source !== 'snapshot') {
          recordCustomCitySearch(location, result.source);
          if (!isAdmin) {
            setCustomSearches(getCustomCitySearches());
          }
        }
        setBundle(result);
        setErrorState(null);
        setRateLimitBlock(null);
        setSettledKey(reqKey);
        setSelectedEventId((prevId) => {
          const matching = result.events.find((ev) => ev.id === prevId);
          return matching ? matching.id : pickDefaultEventId(result.events);
        });
      } catch (err: unknown) {
        if (cancelled) return;

        const blockStatus: RateLimitStatus | null =
          err instanceof RateLimitBlockError
            ? err.status
            : err instanceof ServerPolicyBlockError
              ? {
                  allowed: false,
                  reason: err.reason,
                  retryAfterSec: err.retryAfterSec,
                  usedLastHour: err.usedLastHour,
                  hourlyLimit: err.hourlyLimit,
                }
              : null;

        // If the user explicitly clicked "Compare with ECMWF/GFS" on an already-loaded live
        // forecast and hit the cooldown/quota, keep their live forecast intact and show the notice.
        if (
          blockStatus &&
          reloadState.requestFullModels &&
          !reloadState.forceLive
        ) {
          setRateLimitBlock({ key: reqKey, status: blockStatus });
          setErrorState(null);
          setSettledKey(reqKey);
          return;
        }

        // Tier 4a: Attempt seamless Regional Proxy fallback (<=120 km) so nearby custom cities
        // still get a full interactive forecast with exact local solar times & azimuths.
        const proxyBundle = await tryLoadRegionalProxyForecast(
          location,
          activeModel,
          120,
        ).catch(() => null);
        if (cancelled) return;

        if (proxyBundle) {
          recordCustomCitySearch(location, 'regional_proxy');
          if (!isAdmin) {
            setCustomSearches(getCustomCitySearches());
          }
          setBundle(proxyBundle);
          setSelectedEventId((prevId) => {
            const matching = proxyBundle.events.find((ev) => ev.id === prevId);
            return matching ? matching.id : pickDefaultEventId(proxyBundle.events);
          });

          // If the user explicitly clicked "Fetch Exact Live Data" / "Compare Model" while
          // rate-limited, surface the non-blocking cooldown notice above the working proxy view.
          if (blockStatus && reloadState.explicitLiveAttempt) {
            setRateLimitBlock({ key: reqKey, status: blockStatus });
            setErrorState(null);
          } else {
            setRateLimitBlock(null);
            setErrorState(null);
          }
          setSettledKey(reqKey);
          return;
        }

        // Tier 4b: >120 km away and blocked or offline — show rate-limit/error notice alongside
        // exact Astronomical sunrise/sunset timings and live Windy Clouds map.
        if (blockStatus) {
          setRateLimitBlock({ key: reqKey, status: blockStatus });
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
      }
    };

    void loadForecast();

    return () => {
      cancelled = true;
    };
  }, [location, activeModel, reloadState, isAdmin, accessPolicy]);

  const activeBundle =
    bundle && bundle.activeModel === activeModel &&
    Math.abs(bundle.location.lat - location.lat) < 0.0001 &&
    Math.abs(bundle.location.lon - location.lon) < 0.0001
      ? bundle
      : null;

  const timezone = activeBundle?.timezone ?? location.timezone;
  const offsetSeconds = activeBundle?.utcOffsetSeconds ?? Math.round(location.lon / 15) * 3600;

  useEffect(() => watchForecastWindow(timezone, offsetSeconds, (nowMs, dateChanged) => {
    if (dateChanged) {
      // Correct yesterday's labels immediately, even offline or during a slow load.
      setBundle((previous) => advanceVisibleDates(previous, nowMs));
      setSelectedEventId('');
      setIsPlaying(false);
    }
    setReloadState((previous) => ({
      nonce: previous.nonce + 1,
      forceLive: false,
      requestFullModels: false,
      explicitLiveAttempt: false,
    }));
  }), [timezone, offsetSeconds]);

  // GitHub may publish later than the scheduled slot. Recheck the small static
  // manifest while waiting. A polling miss must never start a live weather call.
  useEffect(() => {
    if (loading) return;
    const direct = findNearestPreloadedCity(location.lat, location.lon);
    const slug = direct?.slug ?? activeBundle?.snapshotSlug;
    const loadedAt = activeBundle?.generatedAtMs ?? 0;
    let cancelled = false;
    let timer: number;

    const check = async (force: boolean) => {
      if (document.hidden || cancelled) return;
      const data = await fetchSnapshotManifest(force);
      if (cancelled || document.hidden) return;
      if (data) setManifest(data);
      if (!slug || reloadState.forceLive) return;

      const publishedAt = data?.cities.find((city) => city.slug === slug)?.generatedAtMs ?? 0;
      if (publishedAt > loadedAt) {
        const updated = await (direct
          ? tryLoadPreloadedForecast(location, activeModel)
          : tryLoadRegionalProxyForecast(location, activeModel)
        ).catch(() => null);
        if (cancelled || document.hidden) return;
        if (updated?.snapshotSlug === slug && updated.generatedAtMs > loadedAt) {
          setBundle(updated);
          setSelectedEventId((id) => id || pickDefaultEventId(updated.events));
          setRateLimitBlock(null);
          setErrorState(null);
          return;
        }
      }
      if (loadedAt < getActiveSlotStartMs() || loadedAt < publishedAt) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void check(true), 2 * 60_000);
      }
    };
    const resume = () => {
      window.clearTimeout(timer);
      void check(false);
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [loading, location, activeModel, activeBundle, reloadState.forceLive]);

  const displayLocation: LocationPoint = useMemo(() => {
    if (activeBundle) {
      return {
        ...location,
        elevationM: activeBundle.location.elevationM ?? location.elevationM,
        timezone: activeBundle.timezone ?? location.timezone,
      };
    }
    return location;
  }, [activeBundle, location]);

  const events = useMemo(() => activeBundle?.events ?? [], [activeBundle]);
  const alternateEvents = activeBundle?.alternateModelEvents;

  const showAstroFallback =
    !loading && !activeBundle && (activeRateLimit !== null || errorMessage !== null);

  const astroFallbackGeometries: SolarEventGeometry[] = useMemo(() => {
    if (!showAstroFallback) return [];
    return buildAstronomicalFallbackGeometries(location);
  }, [showAstroFallback, location]);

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
    ? `${activeEvent.id}|${activeEvent.model}|${activeBundle?.generatedAtMs ?? 0}`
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
    setReloadState((prev) => ({
      nonce: prev.nonce,
      forceLive: false,
      requestFullModels: false,
      explicitLiveAttempt: false,
    }));
    setLocation(enrichWithCatalogMatch(loc));
  }, []);

  const handleMapClickLocation = useCallback((lat: number, lon: number) => {
    handleSelectLocation(reverseLabelLocation(lat, lon));
  }, [handleSelectLocation]);

  const handleChangeModel = useCallback((model: WeatherModel) => {
    // A manual refresh applies only to that request. Allow a cached model swap.
    setReloadState((prev) => ({ ...prev, forceLive: false, explicitLiveAttempt: false }));
    setActiveModel(model);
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
    const normalized = normalizePolicy(nextPolicy);
    savePublicAccessPolicy(normalized);
    setAccessPolicy(normalized);
    const user = auth.currentUser;
    if (isOwnerAdminUser(user) && user) {
      void setDoc(doc(db, 'app_config', 'access_policy'), {
        ...normalized,
        updatedBy: user.email ?? user.uid,
        updatedAt: Date.now(),
      }).catch((err) =>
        handleFirestoreError(err, OperationType.WRITE, 'app_config/access_policy'),
      );
    }
  }, []);

  const handleAdminLoginSuccess = useCallback(() => {
    // onAuthStateChanged updates authUser and derives isAdmin automatically.
  }, []);

  const handleAdminLogout = useCallback(() => {
    setAdminOpen(false);
  }, []);

  const isCurrentSaved = useMemo(
    () =>
      savedLocations.some(
        (s) =>
          Math.abs(s.lat - displayLocation.lat) < 0.01 &&
          Math.abs(s.lon - displayLocation.lon) < 0.01,
      ),
    [savedLocations, displayLocation.lat, displayLocation.lon],
  );

  const handleToggleSaveLocation = useCallback(async (loc: LocationPoint) => {
    if (savingSpotLockRef.current) return;
    savingSpotLockRef.current = true;
    setSavingSpot(true);
    try {
      let user = auth.currentUser;
      if (!user) {
        try {
          user = await signInWithGooglePopup();
        } catch {
          return;
        }
        if (!user) return;
      }
      const matched = savedLocations.find(
        (s) =>
          Math.abs(s.lat - loc.lat) < 0.01 && Math.abs(s.lon - loc.lon) < 0.01,
      );
      if (matched?.savedDocId) {
        try {
          await deleteDoc(doc(db, 'saved_locations', matched.savedDocId));
        } catch (err) {
          handleFirestoreError(
            err,
            OperationType.DELETE,
            `saved_locations/${matched.savedDocId}`,
          );
        }
      } else {
        const fmtCoord2 = (n: number) => {
          const v = Math.round(n * 100) / 100;
          return (Object.is(v, -0) ? 0 : v).toFixed(2);
        };
        const docId = `${user.uid}_${fmtCoord2(loc.lat)}_${fmtCoord2(loc.lon)}`;
        const targetRef = doc(db, 'saved_locations', docId);
        let existingExists = false;
        try {
          const existingSnap = await getDoc(targetRef);
          existingExists = existingSnap.exists();
        } catch (err) {
          handleFirestoreError(
            err,
            OperationType.GET,
            `saved_locations/${docId}`,
          );
          return;
        }
        if (existingExists) {
          try {
            await deleteDoc(targetRef);
          } catch (err) {
            handleFirestoreError(
              err,
              OperationType.DELETE,
              `saved_locations/${docId}`,
            );
          }
          return;
        }
        const trimmedName = loc.name?.trim() ?? '';
        const cleanName = (
          trimmedName || `${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)}`
        ).slice(0, 120);
        const payload: Record<string, unknown> = {
          ownerId: user.uid,
          name: cleanName,
          lat: loc.lat,
          lon: loc.lon,
          createdAt: Date.now(),
        };
        const trimmedZh = loc.nameZh?.trim() ?? '';
        if (trimmedZh) {
          payload.nameZh = trimmedZh.slice(0, 120);
        }
        const trimmedCountry = loc.country?.trim() ?? '';
        if (trimmedCountry) {
          payload.country = trimmedCountry.slice(0, 80);
        }
        try {
          await setDoc(targetRef, payload);
        } catch (err) {
          handleFirestoreError(
            err,
            OperationType.WRITE,
            `saved_locations/${docId}`,
          );
        }
      }
    } finally {
      savingSpotLockRef.current = false;
      setSavingSpot(false);
    }
  }, [savedLocations]);

  const handleForceLiveRefresh = useCallback(() => {
    setReloadState((prev) => ({
      nonce: prev.nonce + 1,
      forceLive: true,
      requestFullModels: true,
      explicitLiveAttempt: true,
    }));
  }, []);

  const handleRequestExactLive = useCallback(() => {
    setReloadState((prev) => ({
      nonce: prev.nonce + 1,
      forceLive: true,
      requestFullModels: isAdmin,
      explicitLiveAttempt: true,
    }));
  }, [isAdmin]);

  const handleLoadCompanionModel = useCallback(() => {
    setReloadState((prev) => ({
      nonce: prev.nonce + 1,
      forceLive: false,
      requestFullModels: true,
      explicitLiveAttempt: true,
    }));
  }, []);

  const handleClearAllCaches = useCallback(async () => {
    await clearForecastCache();
    void fetchSnapshotManifest(true).then((m) => setManifest(m));
    setReloadState((prev) => ({
      nonce: prev.nonce + 1,
      forceLive: false,
      requestFullModels: false,
      explicitLiveAttempt: false,
    }));
  }, []);

  const handleSelectCustomCity = useCallback((record: CustomCitySearchRecord) => {
    setPickerTelemetry(null);
    setIsPlaying(false);
    setReloadState((prev) => ({
      nonce: prev.nonce,
      forceLive: false,
      requestFullModels: false,
      explicitLiveAttempt: false,
    }));
    setLocation(
      enrichWithCatalogMatch({
        name: record.name,
        nameZh: record.nameZh,
        country: record.country,
        lat: record.lat,
        lon: record.lon,
      }),
    );
    setAdminOpen(false);
  }, []);

  const handleClearCustomSearches = useCallback(() => {
    clearCustomCitySearches();
    const toDelete = customSearches.filter(
      (r) => typeof r.id === 'string' && /^[a-zA-Z0-9._,-]{1,120}$/.test(r.id),
    );
    setCustomSearches([]);
    if (isOwnerAdminUser(auth.currentUser) && toDelete.length > 0) {
      void Promise.all(
        toDelete.map((r) =>
          deleteDoc(doc(db, 'search_telemetry', r.id!)).catch((err) =>
            handleFirestoreError(
              err,
              OperationType.DELETE,
              `search_telemetry/${r.id}`,
            ),
          ),
        ),
      );
    }
  }, [customSearches]);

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
    setReloadState((prev) => ({
      nonce: prev.nonce + 1,
      forceLive: prev.forceLive,
      requestFullModels: prev.requestFullModels,
      explicitLiveAttempt: true,
    }));
  }, []);

  const snapshotSlotLabel = useMemo(() => {
    const slotId = activeBundle?.snapshotSlotId ?? manifest?.slotId;
    if (!slotId) return undefined;
    return formatRefreshSlotLabel(slotId, locale);
  }, [activeBundle?.snapshotSlotId, manifest?.slotId, locale]);

  const updatedLabel = useMemo(() => {
    if (!activeBundle) return '';
    try {
      const date = new Date(activeBundle.generatedAtMs);
      return date.toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      return '';
    }
  }, [activeBundle, locale]);

  return (
    <div className="app-shell">
      <HeaderBar
        location={displayLocation}
        activeModel={activeModel}
        locale={locale}
        loading={loading}
        presets={PRESET_LOCATIONS}
        savedLocations={savedLocations}
        isCurrentSaved={isCurrentSaved}
        savingSpot={savingSpot}
        isAdmin={isAdmin}
        forecastSource={activeBundle?.source}
        proxyReference={activeBundle?.proxyReference}
        snapshotSlotLabel={snapshotSlotLabel}
        onSelectLocation={handleSelectLocation}
        onToggleSaveLocation={(loc) => void handleToggleSaveLocation(loc)}
        onChangeModel={handleChangeModel}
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

          {/* Astronomical Fallback Strip (>120 km custom city when live API is temporarily limited/offline) */}
          {showAstroFallback && astroFallbackGeometries.length > 0 ? (
            <section
              className="astro-fallback-card"
              id="astro-fallback-card"
              aria-label={t.astroFallback.title}
            >
              <div className="astro-fallback-head">
                <div className="astro-fallback-title-group">
                  <span className="section-eyebrow">{t.astroFallback.eyebrow}</span>
                  <h2 className="astro-fallback-title">
                    {formatLocationDisplayName(displayLocation, locale)} · {t.astroFallback.title}
                  </h2>
                  <p className="astro-fallback-desc">{t.astroFallback.body}</p>
                </div>
                <button
                  type="button"
                  id="astro-fallback-retry-btn"
                  className="dossier-action-btn"
                  onClick={handleRetry}
                >
                  <RefreshCw size={13} />
                  {t.astroFallback.retryLiveBtn}
                </button>
              </div>

              <div className="astro-fallback-grid">
                {astroFallbackGeometries.map((geo) => (
                  <article
                    key={`${geo.dateISO}_${geo.kind}`}
                    className="astro-fallback-item"
                  >
                    <div className="astro-fallback-item-top">
                      <span>{formatDayLabel(geo.dayIndex, geo.dateISO, locale)}</span>
                      <span
                        className={`astro-fallback-item-kind astro-fallback-item-kind--${geo.kind}`}
                      >
                        {geo.kind === 'sunrise' ? (
                          <>
                            <Sunrise size={12} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                            {t.astroFallback.sunriseLabel}
                          </>
                        ) : (
                          <>
                            <Sunset size={12} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                            {t.astroFallback.sunsetLabel}
                          </>
                        )}
                      </span>
                    </div>
                    <div className="astro-fallback-item-time">{geo.localTimeStr}</div>
                    <div className="astro-fallback-item-meta">
                      <span>
                        {t.astroFallback.azimuthLabel}: {Math.round(geo.azimuthDeg)}° {geo.compassDir}
                      </span>
                      <span>
                        {t.astroFallback.goldenHourLabel}: {geo.goldenHourStartStr}–{geo.goldenHourEndStr}
                      </span>
                    </div>
                  </article>
                ))}
              </div>

              <div className="astro-fallback-footer">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Compass size={13} />
                  {t.astroFallback.windyHint}
                </span>
                <span className="mono">
                  {displayLocation.lat.toFixed(3)}°, {displayLocation.lon.toFixed(3)}°
                </span>
              </div>
            </section>
          ) : (
            /* 3-Day / 6-Event Sunrise & Sunset Forecast Strip */
            <ForecastStrip
              events={events}
              alternateEvents={alternateEvents}
              selectedEventId={activeEvent?.id ?? selectedEventId}
              locale={locale}
              loading={loading && events.length === 0}
              onSelectEvent={handleSelectEvent}
            />
          )}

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
              source={activeBundle?.source}
              proxyReference={activeBundle?.proxyReference}
              snapshotSlotLabel={snapshotSlotLabel}
              generatedAtMs={activeBundle?.generatedAtMs}
              loadingLiveAction={loading}
              onRequestExactLive={handleRequestExactLive}
              onLoadCompanionModel={handleLoadCompanionModel}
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
              ? '日本与中国主要城市每日 5 次定时预载刷新（00:00 / 04:30 / 09:00 / 13:30 / 15:30 JST）· 全球任意城市按需实时与区域参考回退'
              : 'Scheduled 5×/day preloaded forecasts for major cities in Japan and China (00:00 / 04:30 / 09:00 / 13:30 / 15:30 JST) · On-demand live & regional proxy fallback worldwide'}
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
        currentUserEmail={authUser?.email ?? null}
        locale={locale}
        location={displayLocation}
        bundle={activeBundle}
        manifest={manifest}
        windyApiKey={windyApiKey}
        policy={accessPolicy}
        customSearches={customSearches}
        onClose={() => setAdminOpen(false)}
        onLoginSuccess={handleAdminLoginSuccess}
        onLogout={handleAdminLogout}
        onUpdateWindyKey={handleUpdateWindyKey}
        onUpdatePolicy={handleUpdatePolicy}
        onForceLiveRefresh={handleForceLiveRefresh}
        onClearAllCaches={handleClearAllCaches}
        onSelectCustomCity={handleSelectCustomCity}
        onClearCustomSearches={handleClearCustomSearches}
      />
    </div>
  );
}
