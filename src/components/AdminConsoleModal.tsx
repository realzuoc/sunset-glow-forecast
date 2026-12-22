import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Clock,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  MapPin,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ForecastSource,
  FullForecastBundle,
  Locale,
  LocationPoint,
  PublicAccessPolicy,
  SnapshotManifest,
} from '../engine/types';
import {
  formatEventKind,
  formatForecastSource,
  formatLocationDisplayName,
  formatProxyStationName,
  formatRefreshSlotLabel,
  formatShortDateLabel,
  getStrings,
} from '../i18n/translations';
import { signOut } from 'firebase/auth';
import { collection, getCountFromServer } from 'firebase/firestore';
import {
  auth,
  db,
  getStandaloneBrowserUrl,
  handleFirestoreError,
  isEmbeddedPreview,
  OperationType,
  signInWithGooglePopup,
} from '../firebase';
import {
  clearCustomCitySearches,
  DEFAULT_PUBLIC_POLICY,
  getCustomCitySearches,
  getLiveApiUsageStats,
  resetLiveApiUsage,
} from '../services/accessControl';
import type {
  CustomCitySearchRecord,
  LiveApiUsageStats,
} from '../services/accessControl';
import { DEFAULT_WINDY_API_KEY } from '../services/presets';
import {
  getNextRefreshTimestampMs,
  JST_OFFSET_MS,
  REFRESH_SLOTS_JST,
} from '../services/refreshSchedule';

export interface AdminConsoleModalProps {
  open: boolean;
  isAdmin: boolean;
  currentUserEmail?: string | null;
  locale: Locale;
  location: LocationPoint;
  bundle: FullForecastBundle | null;
  manifest: SnapshotManifest | null;
  windyApiKey: string;
  policy: PublicAccessPolicy;
  customSearches?: CustomCitySearchRecord[];
  onClose: () => void;
  onLoginSuccess: () => void;
  onLogout: () => void;
  onUpdateWindyKey: (key: string) => void;
  onUpdatePolicy: (policy: PublicAccessPolicy) => void;
  onForceLiveRefresh: () => void;
  onClearAllCaches: () => void;
  onSelectCustomCity?: (record: CustomCitySearchRecord) => void;
  onClearCustomSearches?: () => void;
}

type AdminTabId = 'overview' | 'limits' | 'keys' | 'diagnostics';

const WORKFLOW_URL =
  'https://github.com/realzuoc/sunset-glow-forecast/actions/workflows/update-forecasts.yml';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtcTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

function formatJstTimestamp(ms: number): string {
  const d = new Date(ms + JST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} JST`;
}

function formatCountdown(targetMs: number, nowMs: number, locale: Locale, imminentLabel: string): string {
  const deltaMs = targetMs - nowMs;
  if (deltaMs <= 30_000) return imminentLabel;
  const totalMin = Math.ceil(deltaMs / 60_000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (locale === 'zh') {
    return hours > 0 ? `${hours} 小时 ${mins} 分` : `${mins} 分钟`;
  }
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function formatSourceShort(source: ForecastSource | undefined, locale: Locale): string {
  return formatForecastSource(source ?? 'live', locale);
}

function getSourcePillModifier(source: ForecastSource): string {
  switch (source) {
    case 'snapshot':
      return 'is-snapshot';
    case 'live':
      return 'is-live';
    case 'live_lite':
      return 'is-live-lite';
    case 'cached_live':
      return 'is-cached-live';
    case 'regional_proxy':
      return 'is-proxy';
  }
}

function formatShortCoords(lat: number, lon: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latDir}, ${Math.abs(lon).toFixed(2)}°${lonDir}`;
}

function formatCompactTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/* --------------------------------------------------------------------------
   Login Gate Dialog (when !isAdmin)
   -------------------------------------------------------------------------- */

interface AdminLoginGateProps {
  locale: Locale;
  currentUserEmail?: string | null;
  onClose: () => void;
  onLoginSuccess: () => void;
}

function AdminLoginGate({
  locale,
  currentUserEmail,
  onClose,
  onLoginSuccess,
}: AdminLoginGateProps) {
  const t = getStrings(locale);
  const [verifying, setVerifying] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [showOpenInBrowser, setShowOpenInBrowser] = useState<boolean>(isEmbeddedPreview);

  const handleGoogleSignIn = async () => {
    if (verifying) return;
    setVerifying(true);
    setAuthError(null);
    try {
      const user = await signInWithGooglePopup();
      if (user) {
        onLoginSuccess();
      }
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenInBrowser(true);
      }
      setAuthError(
        err instanceof Error ? err.message : t.admin.invalidCredentials,
      );
    } finally {
      setVerifying(false);
    }
  };

  const handleSignOutNonOwner = async () => {
    setVerifying(true);
    try {
      await signOut(auth);
      setAuthError(null);
    } finally {
      setVerifying(false);
    }
  };

  const standaloneUrl = getStandaloneBrowserUrl();

  return (
    <div
      id="admin-login-modal"
      className="modal-dialog admin-login-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-login-title"
    >
      <div className="modal-header">
        <div>
          <span className="section-eyebrow admin-eyebrow">
            <Lock size={11} aria-hidden="true" />
            <span>{t.admin.gateEyebrow}</span>
          </span>
          <h2 id="admin-login-title" className="modal-title">
            {t.admin.gateTitle}
          </h2>
          <p className="modal-subtitle">{t.admin.gateSubtitle}</p>
        </div>
        <button
          id="admin-modal-close-btn"
          type="button"
          className="modal-close-btn"
          onClick={onClose}
          aria-label={t.admin.closeLabel}
          title={t.admin.closeLabel}
        >
          <X size={16} />
        </button>
      </div>

      <div className="admin-login-form">
        {currentUserEmail ? (
          <>
            <div id="admin-login-error" className="admin-inline-error" role="alert">
              {t.admin.invalidCredentials} ({currentUserEmail})
            </div>
            <button
              id="admin-switch-account-btn"
              type="button"
              className="obs-btn obs-btn--ghost admin-submit-btn"
              disabled={verifying}
              onClick={() => void handleSignOutNonOwner()}
            >
              <LogOut size={14} />
              <span>{t.admin.signOutBtn}</span>
            </button>
          </>
        ) : (
          <button
            id="admin-login-submit"
            type="button"
            className="obs-btn obs-btn--primary admin-submit-btn"
            disabled={verifying}
            onClick={() => void handleGoogleSignIn()}
          >
            {verifying ? <Loader2 size={14} className="obs-spin" /> : <ShieldCheck size={14} />}
            <span>{verifying ? t.admin.verifyingBtn : t.admin.signInBtn}</span>
          </button>
        )}

        {authError ? (
          <div id="admin-auth-error" className="admin-inline-error" role="alert">
            {authError}
          </div>
        ) : null}

        {showOpenInBrowser && standaloneUrl ? (
          <a
            href={standaloneUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="admin-inline-link"
          >
            <span>Open in Browser to Sign In</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        ) : null}

        <p className="admin-owner-note">{t.admin.ownerOnlyNotice}</p>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Root Administrator Control Console (when isAdmin)
   -------------------------------------------------------------------------- */

interface AdminRootConsoleProps {
  locale: Locale;
  location: LocationPoint;
  bundle: FullForecastBundle | null;
  manifest: SnapshotManifest | null;
  windyApiKey: string;
  policy: PublicAccessPolicy;
  customSearches?: CustomCitySearchRecord[];
  onClose: () => void;
  onLogout: () => void;
  onUpdateWindyKey: (key: string) => void;
  onUpdatePolicy: (policy: PublicAccessPolicy) => void;
  onForceLiveRefresh: () => void;
  onClearAllCaches: () => void;
  onSelectCustomCity?: (record: CustomCitySearchRecord) => void;
  onClearCustomSearches?: () => void;
}

function AdminRootConsole({
  locale,
  location,
  bundle,
  manifest,
  windyApiKey,
  policy,
  customSearches,
  onClose,
  onLogout,
  onUpdateWindyKey,
  onUpdatePolicy,
  onForceLiveRefresh,
  onClearAllCaches,
  onSelectCustomCity,
  onClearCustomSearches,
}: AdminRootConsoleProps) {
  const t = getStrings(locale);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTabId>('overview');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Tab 1 action feedback & custom search telemetry
  const [refreshNotice, setRefreshNotice] = useState(false);
  const [cacheNotice, setCacheNotice] = useState(false);
  const [localCustomSearches, setLocalCustomSearches] = useState<CustomCitySearchRecord[]>(() =>
    getCustomCitySearches(),
  );
  const [customClearNotice, setCustomClearNotice] = useState(false);

  // Tab 2 draft policy & rolling usage stats
  const [draftOverride, setDraftOverride] = useState<PublicAccessPolicy | null>(null);
  const draftPolicy = draftOverride ?? policy;
  const setDraftPolicy = (
    updater: (prev: PublicAccessPolicy) => PublicAccessPolicy,
  ) => setDraftOverride((prev) => updater(prev ?? policy));
  const [usageStats, setUsageStats] = useState<LiveApiUsageStats>(() => getLiveApiUsageStats());
  const [policySavedNotice, setPolicySavedNotice] = useState(false);
  const [usageResetNotice, setUsageResetNotice] = useState(false);
  const [cacheCounts, setCacheCounts] = useState<{ shared: number; snapshots: number } | null>(null);

  // Tab 3 Windy API key draft
  const [draftWindyKey, setDraftWindyKey] = useState<string>(windyApiKey);
  const [keySavedNotice, setKeySavedNotice] = useState(false);

  useEffect(() => {
    let active = true;
    if (activeTab === 'diagnostics') {
      void (async () => {
        const readCount = async (name: string): Promise<number> => {
          try {
            const snap = await getCountFromServer(collection(db, name));
            return snap.data().count;
          } catch (err) {
            try {
              handleFirestoreError(err, OperationType.LIST, name);
            } catch {
              // Error already logged in structured JSON format; avoid unhandled rejection.
            }
            return 0;
          }
        };
        const [shared, snapshots] = await Promise.all([
          readCount('shared_forecasts'),
          readCount('preloaded_snapshots'),
        ]);
        if (active) {
          setCacheCounts({ shared, snapshots });
        }
      })();
    }
    return () => {
      active = false;
    };
  }, [activeTab]);

  useEffect(() => {
    closeBtnRef.current?.focus();
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      setUsageStats(getLiveApiUsageStats());
      if (customSearches === undefined) {
        setLocalCustomSearches(getCustomCitySearches());
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [customSearches]);

  const resolvedCustomSearches = customSearches ?? localCustomSearches;

  // Overview stats
  const cities = manifest?.cities ?? [];
  const japanCount = cities.filter(
    (c) =>
      c.country?.toLowerCase() === 'japan' ||
      c.timezone === 'Asia/Tokyo',
  ).length;
  const globalCount = Math.max(0, cities.length - japanCount);
  const nextRefreshMs = getNextRefreshTimestampMs(nowMs);
  const countdownText = formatCountdown(nextRefreshMs, nowMs, locale, t.admin.countdownNow);
  const activeLocName = formatLocationDisplayName(location, locale);

  // Key status
  const trimmedActiveKey = windyApiKey.trim();
  const isCustomKeyActive =
    trimmedActiveKey.length > 0 && trimmedActiveKey !== DEFAULT_WINDY_API_KEY;

  // Usage bar ratio
  const quotaMax = Math.max(1, draftPolicy.publicHourlyQuota);
  const usagePct = Math.min(100, Math.round((usageStats.usedLastHour / quotaMax) * 100));

  const handleForceRefresh = () => {
    onForceLiveRefresh();
    setRefreshNotice(true);
    window.setTimeout(() => setRefreshNotice(false), 2200);
  };

  const handleClearCaches = () => {
    onClearAllCaches();
    setCacheNotice(true);
    window.setTimeout(() => setCacheNotice(false), 2200);
  };

  const handleSavePolicy = () => {
    const sanitized: PublicAccessPolicy = {
      allowPublicLiveFallback: draftPolicy.allowPublicLiveFallback,
      adminBypassLimits: draftPolicy.adminBypassLimits,
      publicCooldownSec: Math.max(0, Math.min(3600, Math.round(draftPolicy.publicCooldownSec || 0))),
      publicHourlyQuota: Math.max(0, Math.min(500, Math.round(draftPolicy.publicHourlyQuota || 0))),
    };
    setDraftOverride(null);
    onUpdatePolicy(sanitized);
    setPolicySavedNotice(true);
    window.setTimeout(() => setPolicySavedNotice(false), 2000);
  };

  const handleResetPolicy = () => {
    const defaults = { ...DEFAULT_PUBLIC_POLICY };
    setDraftOverride(null);
    onUpdatePolicy(defaults);
    setPolicySavedNotice(true);
    window.setTimeout(() => setPolicySavedNotice(false), 2000);
  };

  const handleResetUsage = () => {
    resetLiveApiUsage();
    setUsageStats(getLiveApiUsageStats());
    setUsageResetNotice(true);
    window.setTimeout(() => setUsageResetNotice(false), 2000);
  };

  const handleSaveWindyKey = () => {
    const cleaned = draftWindyKey.trim();
    setDraftWindyKey(cleaned);
    onUpdateWindyKey(cleaned);
    setKeySavedNotice(true);
    window.setTimeout(() => setKeySavedNotice(false), 2000);
  };

  const handleResetWindyKey = () => {
    setDraftWindyKey('');
    onUpdateWindyKey('');
    setKeySavedNotice(true);
    window.setTimeout(() => setKeySavedNotice(false), 2000);
  };

  const handleSignOut = () => {
    void signOut(auth).finally(() => onLogout());
  };

  const handleInspectCustomCity = (record: CustomCitySearchRecord) => {
    if (!onSelectCustomCity) return;
    onSelectCustomCity(record);
    onClose();
  };

  const handleClearCustomSearches = () => {
    if (onClearCustomSearches) {
      onClearCustomSearches();
    } else {
      clearCustomCitySearches();
    }
    setLocalCustomSearches([]);
    setCustomClearNotice(true);
    window.setTimeout(() => setCustomClearNotice(false), 2000);
  };

  const tabs: Array<{ id: AdminTabId; label: string; icon: typeof ShieldCheck }> = [
    { id: 'overview', label: t.admin.tabOverview, icon: Clock },
    { id: 'limits', label: t.admin.tabLimits, icon: SlidersHorizontal },
    { id: 'keys', label: t.admin.tabKeys, icon: KeyRound },
    { id: 'diagnostics', label: t.admin.tabDiagnostics, icon: Activity },
  ];

  const bundleSourceLabel = formatSourceShort(bundle?.source, locale);
  const bundleSourceDiagnosticLabel =
    bundle?.source === 'regional_proxy' && bundle.proxyReference
      ? `${bundleSourceLabel} · ${formatProxyStationName(bundle.proxyReference, locale)} (~${Math.max(1, Math.round(bundle.proxyReference.distanceKm))} km)`
      : bundleSourceLabel;

  return (
    <div
      id="admin-console-modal"
      className="modal-dialog admin-console-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-console-title"
    >
      {/* Console Header */}
      <div className="modal-header admin-console-header">
        <div>
          <span className="section-eyebrow admin-eyebrow admin-eyebrow--root">
            <ShieldCheck size={12} aria-hidden="true" />
            <span>{t.admin.consoleEyebrow}</span>
          </span>
          <h2 id="admin-console-title" className="modal-title">
            {t.admin.consoleTitle}
          </h2>
          <p className="modal-subtitle mono">
            {activeLocName} · {location.lat.toFixed(2)}°, {location.lon.toFixed(2)}° ·{' '}
            {bundle ? (bundle.activeModel === 'gfs' ? 'GFS 0.25°' : 'ECMWF IFS') : '—'}
          </p>
        </div>
        <button
          ref={closeBtnRef}
          id="admin-modal-close-btn"
          type="button"
          className="modal-close-btn"
          onClick={onClose}
          aria-label={t.admin.closeLabel}
          title={t.admin.closeLabel}
        >
          <X size={16} />
        </button>
      </div>

      {/* 4-Tab Bar */}
      <div className="admin-tabs" role="tablist" aria-label={t.admin.consoleTitle}>
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`admin-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`admin-panel-${tab.id}`}
              className={`admin-tab-btn${active ? ' admin-tab-btn--active' : ''}`}
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'limits') {
                  setUsageStats(getLiveApiUsageStats());
                }
              }}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Panel */}
      <div className="modal-body admin-console-body">
        {/* TAB 1: Overview & Snapshots */}
        {activeTab === 'overview' ? (
          <section
            id="admin-panel-overview"
            role="tabpanel"
            aria-labelledby="admin-tab-overview"
            className="admin-panel"
          >
            {!manifest ? (
              <div className="admin-callout admin-callout--amber">
                {t.admin.noManifestNotice}
              </div>
            ) : null}

            <dl className="admin-kpi-grid">
              <div className="admin-kpi-cell">
                <dt className="admin-kpi-label">{t.admin.kpiPreloadedCities}</dt>
                <dd className="admin-kpi-value">{cities.length}</dd>
                <dd className="admin-kpi-sub">
                  {t.admin.kpiJapanLabel} {japanCount} · {t.admin.kpiGlobalLabel} {globalCount}
                </dd>
              </div>

              <div className="admin-kpi-cell">
                <dt className="admin-kpi-label">{t.admin.kpiLastSnapshot}</dt>
                <dd className="admin-kpi-value admin-kpi-value--sm">
                  {manifest ? formatRefreshSlotLabel(manifest.slotId, locale) : '—'}
                </dd>
                <dd className="admin-kpi-sub">
                  {manifest ? formatJstTimestamp(manifest.generatedAtMs) : '—'}
                </dd>
              </div>

              <div className="admin-kpi-cell">
                <dt className="admin-kpi-label">{t.admin.kpiNextRefresh}</dt>
                <dd className="admin-kpi-value">{countdownText}</dd>
                <dd className="admin-kpi-sub">{formatJstTimestamp(nextRefreshMs)}</dd>
              </div>

              <div className="admin-kpi-cell">
                <dt className="admin-kpi-label">{t.admin.kpiCurrentLocation}</dt>
                <dd className="admin-kpi-value admin-kpi-value--sm">{activeLocName}</dd>
                <dd className="admin-kpi-sub">{bundleSourceLabel}</dd>
              </div>
            </dl>

            <div className="admin-block">
              <div className="admin-block-head">
                <h3 className="admin-block-title">{t.admin.scheduleTitle}</h3>
                <span className="section-eyebrow">JST (UTC+9)</span>
              </div>
              <p className="admin-block-desc">{t.admin.scheduleSubtitle}</p>

              <div className="admin-schedule-grid">
                {REFRESH_SLOTS_JST.map((win) => {
                  const isLatest = manifest?.slotId === win.id;
                  return (
                    <div
                      key={win.id}
                      className={`admin-schedule-slot${isLatest ? ' admin-schedule-slot--active' : ''}`}
                    >
                      <div className="admin-schedule-time">{win.jstTimeStr.slice(0, 5)}</div>
                      <div className="admin-schedule-name">
                        {locale === 'zh' ? win.labelZh : win.labelEn}
                      </div>
                      {isLatest ? (
                        <span className="admin-slot-tag">{t.admin.slotActiveBadge}</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <div id="admin-custom-searches" className="admin-block admin-custom-searches-card">
              <div className="admin-block-head">
                <div className="admin-custom-searches-title-group">
                  <h3 className="admin-block-title">{t.admin.customSearchesTitle}</h3>
                  <span className="section-eyebrow">{resolvedCustomSearches.length}</span>
                </div>
                <button
                  id="admin-clear-custom-searches-btn"
                  type="button"
                  className="obs-btn obs-btn--ghost admin-custom-clear-btn"
                  disabled={resolvedCustomSearches.length === 0 && !customClearNotice}
                  onClick={handleClearCustomSearches}
                >
                  {customClearNotice ? <Check size={12} /> : <Trash2 size={12} />}
                  <span>
                    {customClearNotice
                      ? t.admin.customSearchesClearDone
                      : t.admin.customSearchesClearBtn}
                  </span>
                </button>
              </div>
              <p className="admin-block-desc">{t.admin.customSearchesSubtitle}</p>

              {resolvedCustomSearches.length > 0 ? (
                <div className="admin-custom-search-list">
                  {resolvedCustomSearches.map((record, idx) => {
                    const display = formatLocationDisplayName(record, locale);
                    const sourceLabel = formatForecastSource(record.lastSource, locale);
                    return (
                      <div
                        key={`${record.lat.toFixed(2)}-${record.lon.toFixed(2)}-${idx}`}
                        className="admin-custom-search-row"
                      >
                        <div className="admin-custom-search-main">
                          <div className="admin-custom-search-title-row">
                            <span className="admin-custom-search-name">{display}</span>
                            {record.country ? (
                              <span className="admin-custom-search-country">{record.country}</span>
                            ) : null}
                          </div>
                          <span className="admin-custom-search-coords mono">
                            {formatShortCoords(record.lat, record.lon)}
                          </span>
                        </div>

                        <div className="admin-custom-search-meta">
                          <span className="admin-custom-hit-badge mono">{record.count}×</span>
                          <span
                            className={`dossier-source-badge dossier-source-badge--${record.lastSource} source-pill ${getSourcePillModifier(record.lastSource)}`}
                          >
                            {sourceLabel}
                          </span>
                          <span className="admin-custom-search-time mono">
                            {formatCompactTimestamp(record.lastSearchedAtMs)}
                          </span>
                        </div>

                        <button
                          id={`admin-inspect-custom-${idx}`}
                          type="button"
                          className="obs-btn admin-inspect-btn"
                          disabled={!onSelectCustomCity}
                          onClick={() => handleInspectCustomCity(record)}
                        >
                          <MapPin size={12} aria-hidden="true" />
                          <span>{t.admin.customSearchesInspectBtn}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="admin-custom-search-empty">{t.admin.customSearchesEmpty}</p>
              )}
            </div>

            <div className="admin-block">
              <h3 className="admin-block-title">{t.admin.actionsTitle}</h3>
              <div className="admin-actions-row">
                <button
                  id="admin-force-refresh-btn"
                  type="button"
                  className="obs-btn obs-btn--primary"
                  onClick={handleForceRefresh}
                >
                  {refreshNotice ? <Check size={14} /> : <RefreshCw size={14} />}
                  <span>
                    {refreshNotice ? t.admin.forceRefreshDone : t.admin.forceRefreshBtn}
                  </span>
                </button>

                <button
                  id="admin-clear-cache-btn"
                  type="button"
                  className="obs-btn"
                  onClick={handleClearCaches}
                >
                  {cacheNotice ? <Check size={14} /> : <Trash2 size={14} />}
                  <span>
                    {cacheNotice ? t.admin.clearCachesDone : t.admin.clearCachesBtn}
                  </span>
                </button>
              </div>

              <a
                id="admin-workflow-link"
                href={WORKFLOW_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="admin-workflow-link"
              >
                <span className="admin-workflow-link-main">
                  <span className="admin-workflow-link-title">{t.admin.workflowLinkLabel}</span>
                  <span className="admin-workflow-link-desc">{t.admin.workflowLinkDesc}</span>
                </span>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            </div>
          </section>
        ) : null}

        {/* TAB 2: Rate Limits & Access */}
        {activeTab === 'limits' ? (
          <section
            id="admin-panel-limits"
            role="tabpanel"
            aria-labelledby="admin-tab-limits"
            className="admin-panel"
          >
            <div className="admin-block">
              <h3 className="admin-block-title">{t.admin.limitsTitle}</h3>
              <p className="admin-block-desc">{t.admin.limitsSubtitle}</p>

              <div className="admin-toggles-list">
                <label htmlFor="admin-policy-bypass-toggle" className="admin-toggle-row">
                  <span className="admin-toggle-text">
                    <span className="admin-toggle-title">{t.admin.bypassLabel}</span>
                    <span className="admin-toggle-desc">{t.admin.bypassDesc}</span>
                  </span>
                  <input
                    id="admin-policy-bypass-toggle"
                    type="checkbox"
                    className="admin-switch-input"
                    checked={draftPolicy.adminBypassLimits}
                    onChange={(e) =>
                      setDraftPolicy((prev) => ({
                        ...prev,
                        adminBypassLimits: e.target.checked,
                      }))
                    }
                  />
                </label>

                <label htmlFor="admin-policy-fallback-toggle" className="admin-toggle-row">
                  <span className="admin-toggle-text">
                    <span className="admin-toggle-title">{t.admin.fallbackLabel}</span>
                    <span className="admin-toggle-desc">{t.admin.fallbackDesc}</span>
                  </span>
                  <input
                    id="admin-policy-fallback-toggle"
                    type="checkbox"
                    className="admin-switch-input"
                    checked={draftPolicy.allowPublicLiveFallback}
                    onChange={(e) =>
                      setDraftPolicy((prev) => ({
                        ...prev,
                        allowPublicLiveFallback: e.target.checked,
                      }))
                    }
                  />
                </label>
              </div>

              <div className="admin-inputs-grid">
                <div className="admin-field">
                  <label htmlFor="admin-policy-cooldown-input" className="settings-field-label">
                    {t.admin.cooldownLabel}
                  </label>
                  <input
                    id="admin-policy-cooldown-input"
                    type="number"
                    min={0}
                    max={3600}
                    step={5}
                    className="settings-input"
                    value={draftPolicy.publicCooldownSec}
                    onChange={(e) => {
                      const next = Number.parseInt(e.target.value, 10);
                      setDraftPolicy((prev) => ({
                        ...prev,
                        publicCooldownSec: Number.isFinite(next) ? next : 0,
                      }));
                    }}
                  />
                  <span className="settings-hint">{t.admin.cooldownHint}</span>
                </div>

                <div className="admin-field">
                  <label htmlFor="admin-policy-quota-input" className="settings-field-label">
                    {t.admin.quotaLabel}
                  </label>
                  <input
                    id="admin-policy-quota-input"
                    type="number"
                    min={0}
                    max={500}
                    step={1}
                    className="settings-input"
                    value={draftPolicy.publicHourlyQuota}
                    onChange={(e) => {
                      const next = Number.parseInt(e.target.value, 10);
                      setDraftPolicy((prev) => ({
                        ...prev,
                        publicHourlyQuota: Number.isFinite(next) ? next : 0,
                      }));
                    }}
                  />
                  <span className="settings-hint">{t.admin.quotaHint}</span>
                </div>
              </div>

              <div className="admin-actions-row">
                <button
                  id="admin-policy-save-btn"
                  type="button"
                  className="obs-btn obs-btn--primary"
                  onClick={handleSavePolicy}
                >
                  {policySavedNotice ? <Check size={14} /> : null}
                  <span>
                    {policySavedNotice ? t.admin.policySavedFeedback : t.admin.savePolicyBtn}
                  </span>
                </button>
                <button
                  id="admin-policy-reset-btn"
                  type="button"
                  className="obs-btn obs-btn--ghost"
                  onClick={handleResetPolicy}
                >
                  <RotateCcw size={13} />
                  <span>{t.admin.resetPolicyBtn}</span>
                </button>
              </div>
            </div>

            <div className="admin-block admin-usage-box">
              <div className="admin-block-head">
                <h3 className="admin-block-title">{t.admin.usageTitle}</h3>
                <span className="mono admin-usage-ratio">
                  {usageStats.usedLastHour} / {draftPolicy.publicHourlyQuota}
                </span>
              </div>

              <div className="admin-usage-track" aria-hidden="true">
                <div
                  className={`admin-usage-fill${usagePct >= 90 ? ' admin-usage-fill--high' : ''}`}
                  style={{ width: `${usagePct}%` }}
                />
              </div>

              <div className="admin-usage-meta">
                <span>
                  {t.admin.usageRollingLabel}:{' '}
                  <strong className="mono">{usageStats.usedLastHour}</strong>
                </span>
                <span>
                  {t.admin.usageLastCallLabel}:{' '}
                  <strong className="mono">
                    {usageStats.lastCallAtMs
                      ? formatUtcTimestamp(usageStats.lastCallAtMs)
                      : t.admin.usageNever}
                  </strong>
                </span>
              </div>

              <div>
                <button
                  id="admin-reset-usage-btn"
                  type="button"
                  className="obs-btn"
                  onClick={handleResetUsage}
                >
                  {usageResetNotice ? <Check size={13} /> : <RotateCcw size={13} />}
                  <span>
                    {usageResetNotice ? t.admin.resetUsageDone : t.admin.resetUsageBtn}
                  </span>
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {/* TAB 3: API Keys & Sensitive Settings */}
        {activeTab === 'keys' ? (
          <section
            id="admin-panel-keys"
            role="tabpanel"
            aria-labelledby="admin-tab-keys"
            className="admin-panel"
          >
            <div className="admin-callout admin-callout--cyan">
              {t.admin.keysSecurityNotice}
            </div>

            <div className="admin-block">
              <h3 className="admin-block-title">{t.admin.keysTitle}</h3>

              <div className="admin-field">
                <label htmlFor="admin-windy-key-input" className="settings-field-label">
                  {t.admin.windyKeyLabel}
                </label>
                <input
                  id="admin-windy-key-input"
                  type="text"
                  className="settings-input"
                  value={draftWindyKey}
                  onChange={(e) => setDraftWindyKey(e.target.value)}
                  placeholder={t.admin.windyKeyPlaceholder}
                  spellCheck={false}
                  autoComplete="off"
                />
                <span className="settings-hint">{t.admin.windyKeyHint}</span>
              </div>

              <div className="settings-status-row">
                <span>
                  <span
                    className={`settings-status-dot${
                      isCustomKeyActive ? '' : ' settings-status-dot--default'
                    }`}
                    aria-hidden="true"
                  />
                  {isCustomKeyActive ? t.admin.windyKeyActive : t.admin.windyKeyFallback}
                </span>
                <a
                  href="https://api.windy.com/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="admin-inline-link"
                >
                  <span>{t.admin.getKeyLink}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </div>

              <div className="admin-actions-row">
                <button
                  id="admin-windy-key-save-btn"
                  type="button"
                  className="obs-btn obs-btn--primary"
                  onClick={handleSaveWindyKey}
                >
                  {keySavedNotice ? <Check size={14} /> : null}
                  <span>
                    {keySavedNotice ? t.admin.keySavedFeedback : t.admin.saveKeyBtn}
                  </span>
                </button>

                <button
                  id="admin-windy-key-reset-btn"
                  type="button"
                  className="obs-btn obs-btn--ghost"
                  onClick={handleResetWindyKey}
                >
                  <RotateCcw size={13} />
                  <span>{t.admin.resetKeyBtn}</span>
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {/* TAB 4: Algorithm & Timestamp Diagnostics */}
        {activeTab === 'diagnostics' ? (
          <section
            id="admin-panel-diagnostics"
            role="tabpanel"
            aria-labelledby="admin-tab-diagnostics"
            className="admin-panel"
          >
            <div className="admin-block">
              <h3 className="admin-block-title">{t.admin.diagTitle}</h3>
              <p className="admin-block-desc">{t.admin.diagLead}</p>

              {bundle && bundle.events.length > 0 ? (
                <>
                  <dl className="admin-diag-meta">
                    <div>
                      <dt>{t.admin.diagLocation}</dt>
                      <dd>{formatLocationDisplayName(bundle.location, locale)}</dd>
                    </div>
                    <div>
                      <dt>{t.admin.diagModel}</dt>
                      <dd className="mono">
                        {bundle.activeModel === 'gfs' ? 'GFS 0.25°' : 'ECMWF IFS'}
                      </dd>
                    </div>
                    <div>
                      <dt>{t.admin.diagSource}</dt>
                      <dd>{bundleSourceDiagnosticLabel}</dd>
                    </div>
                    <div>
                      <dt>{t.admin.diagGenerated}</dt>
                      <dd className="mono">{formatUtcTimestamp(bundle.generatedAtMs)}</dd>
                    </div>
                    <div>
                      <dt>{t.admin.diagTimezone}</dt>
                      <dd className="mono">{bundle.timezone}</dd>
                    </div>
                    {cacheCounts ? (
                      <div>
                        <dt>{locale === 'zh' ? '共享缓存 / 站点快照' : 'Shared Cache / Snapshots'}</dt>
                        <dd className="mono">
                          {cacheCounts.shared} / {cacheCounts.snapshots}
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  <div className="obs-table-wrap">
                    <table id="admin-diagnostics-table" className="obs-table admin-diag-table">
                      <thead>
                        <tr>
                          <th>{t.admin.diagColEvent}</th>
                          <th>{t.admin.diagColLocal}</th>
                          <th>{t.admin.diagColUtc}</th>
                          <th>{t.admin.diagColSource}</th>
                          <th>{t.admin.diagColVividness}</th>
                          <th>{t.admin.diagColCloud}</th>
                          <th>{t.admin.diagColAod}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bundle.events.map((ev) => (
                          <tr key={ev.id}>
                            <td className="mono admin-diag-id">{ev.id}</td>
                            <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                              {formatShortDateLabel(ev.geometry.dateISO, locale)}{' '}
                              {formatEventKind(ev.geometry.kind, locale)}{' '}
                              <strong>{ev.geometry.localTimeStr}</strong>
                            </td>
                            <td className="mono admin-diag-utc">
                              {formatUtcTimestamp(ev.geometry.eventTimestampMs)}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>{bundleSourceLabel}</td>
                            <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                              {ev.rawVividnessIndex.toFixed(2)} →{' '}
                              <strong style={{ color: 'var(--accent-amber)' }}>
                                {ev.vividnessIndex.toFixed(2)}
                              </strong>
                            </td>
                            <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                              {ev.clouds.cloudBaseKm.toFixed(1)} km /{' '}
                              {Math.round(ev.clouds.lowCloudPct)}%
                            </td>
                            <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                              {ev.aerosol.localAod550.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="admin-diag-empty">{t.admin.diagEmpty}</p>
              )}
            </div>
          </section>
        ) : null}
      </div>

      {/* Footer Bar */}
      <div className="admin-modal-footer">
        <span className="admin-session-indicator">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>{t.admin.sessionActiveLabel}</span>
        </span>
        <div className="admin-footer-actions">
          <button
            id="admin-logout-btn"
            type="button"
            className="obs-btn admin-logout-btn"
            onClick={handleSignOut}
          >
            <LogOut size={13} />
            <span>{t.admin.signOutBtn}</span>
          </button>
          <button
            id="admin-footer-close-btn"
            type="button"
            className="obs-btn obs-btn--ghost"
            onClick={onClose}
          >
            <span>{t.admin.closeBtn}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Outer Accessible Modal Shell
   -------------------------------------------------------------------------- */

export function AdminConsoleModal({
  open,
  isAdmin,
  currentUserEmail,
  locale,
  location,
  bundle,
  manifest,
  windyApiKey,
  policy,
  customSearches,
  onClose,
  onLoginSuccess,
  onLogout,
  onUpdateWindyKey,
  onUpdatePolicy,
  onForceLiveRefresh,
  onClearAllCaches,
  onSelectCustomCity,
  onClearCustomSearches,
}: AdminConsoleModalProps) {
  useEffect(() => {
    if (!open) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      id="admin-modal-backdrop"
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {isAdmin ? (
        <AdminRootConsole
          locale={locale}
          location={location}
          bundle={bundle}
          manifest={manifest}
          windyApiKey={windyApiKey}
          policy={policy}
          customSearches={customSearches}
          onClose={onClose}
          onLogout={onLogout}
          onUpdateWindyKey={onUpdateWindyKey}
          onUpdatePolicy={onUpdatePolicy}
          onForceLiveRefresh={onForceLiveRefresh}
          onClearAllCaches={onClearAllCaches}
          onSelectCustomCity={onSelectCustomCity}
          onClearCustomSearches={onClearCustomSearches}
        />
      ) : (
        <AdminLoginGate
          locale={locale}
          currentUserEmail={currentUserEmail}
          onClose={onClose}
          onLoginSuccess={onLoginSuccess}
        />
      )}
    </div>
  );
}
