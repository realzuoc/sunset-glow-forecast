import type { CSSProperties } from 'react';
import {
  BookOpen,
  Clock,
  Compass,
  Crosshair,
  Database,
  Layers,
  Loader2,
  Radio,
  Sunrise,
  Sunset,
} from 'lucide-react';
import type {
  EventForecast,
  ForecastSource,
  Locale,
  ProxyReferenceInfo,
  UncertaintyLevel,
  WindyPickerTelemetry,
} from '../engine/types';
import {
  formatAodGrade,
  formatCloudGenus,
  formatCloudPhase,
  formatDayLabel,
  formatEventKind,
  formatForecastSource,
  formatPhenomenonTitle,
  formatProxyExplanation,
  formatProxyStationName,
  formatShortDateLabel,
  formatTierLabel,
  formatUncertaintyLevel,
  getStrings,
  getTierColorVar,
} from '../i18n/translations';

export interface ForecastDossierProps {
  event: EventForecast | null;
  alternateEvent?: EventForecast | null;
  locale: Locale;
  pickerTelemetry: WindyPickerTelemetry | null;
  source?: ForecastSource;
  snapshotSlotLabel?: string;
  generatedAtMs?: number;
  proxyReference?: ProxyReferenceInfo;
  onRequestExactLive?: () => void;
  onLoadCompanionModel?: () => void;
  loadingLiveAction?: boolean;
  onOpenMethodology: () => void;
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

function buildSpectrumGradient(colors: string[]): string {
  if (!colors || colors.length === 0) {
    return 'linear-gradient(90deg, hsl(218, 19%, 15%), hsl(218, 19%, 18%))';
  }
  if (colors.length === 1) return colors[0];
  return `linear-gradient(90deg, ${colors.join(', ')})`;
}

function formatModelTag(model: 'gfs' | 'ecmwf'): string {
  return model === 'gfs' ? 'GFS' : 'ECMWF';
}

function getAgreementStatus(
  diffAbs: number,
): 'high' | 'moderate' | 'divergent' {
  if (diffAbs <= 0.22) return 'high';
  if (diffAbs <= 0.45) return 'moderate';
  return 'divergent';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtcTarget(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

export function ForecastDossier({
  event,
  alternateEvent,
  locale,
  pickerTelemetry,
  source,
  snapshotSlotLabel,
  generatedAtMs,
  proxyReference,
  onRequestExactLive,
  onLoadCompanionModel,
  loadingLiveAction,
  onOpenMethodology,
}: ForecastDossierProps) {
  const t = getStrings(locale);

  if (!event) {
    return (
      <aside className="dossier-panel" aria-label={t.dossier.eyebrow}>
        <div className="dossier-empty">{t.dossier.selectEventHint}</div>
      </aside>
    );
  }

  const tierInfo = formatTierLabel(event.tier, locale);
  const tierColor = getTierColorVar(event.tier);
  const aodInfo = formatAodGrade(event.aerosol.grade, locale);
  const genusInfo = formatCloudGenus(event.clouds.primaryGenus, locale);
  const phaseLabel = formatCloudPhase(event.clouds.phase, locale);
  const isSunrise = event.geometry.kind === 'sunrise';
  const hazePenaltyRounded = Math.round(event.aerosol.hazePenaltyPct);

  const verdict = locale === 'zh' ? event.shootBrief.verdictZh : event.shootBrief.verdictEn;
  const cameraTip =
    locale === 'zh' ? event.shootBrief.cameraTipZh : event.shootBrief.cameraTipEn;

  const modelSpread =
    alternateEvent != null
      ? {
          diff: event.vividnessIndex - alternateEvent.vividnessIndex,
          status: getAgreementStatus(
            Math.abs(event.vividnessIndex - alternateEvent.vividnessIndex),
          ),
        }
      : null;

  const uncertaintyFactors: Array<{
    key: string;
    name: string;
    level: UncertaintyLevel;
    metric: string;
    detail: string;
  }> = [
    {
      key: 'saturation',
      name: t.dossier.factorSaturation,
      level: event.uncertainty.factors.saturationMargin.level,
      metric: `ΔT ${event.uncertainty.factors.saturationMargin.valueC.toFixed(1)}°C`,
      detail:
        locale === 'zh'
          ? event.uncertainty.factors.saturationMargin.detailZh
          : event.uncertainty.factors.saturationMargin.detailEn,
    },
    {
      key: 'boundary',
      name: t.dossier.factorBoundary,
      level: event.uncertainty.factors.boundaryGradient.level,
      metric: `${Math.round(event.uncertainty.factors.boundaryGradient.gradientPctPer100km)}%/100km`,
      detail:
        locale === 'zh'
          ? event.uncertainty.factors.boundaryGradient.detailZh
          : event.uncertainty.factors.boundaryGradient.detailEn,
    },
    {
      key: 'wind',
      name: t.dossier.factorWind,
      level: event.uncertainty.factors.azimuthWind.level,
      metric: `${event.uncertainty.factors.azimuthWind.speedMs.toFixed(1)} m/s`,
      detail:
        locale === 'zh'
          ? event.uncertainty.factors.azimuthWind.detailZh
          : event.uncertainty.factors.azimuthWind.detailEn,
    },
    {
      key: 'blocking',
      name: t.dossier.factorBlocking,
      level: event.uncertainty.factors.blockingClutter.level,
      metric: `${Math.round(event.uncertainty.factors.blockingClutter.blockingPct)}%`,
      detail:
        locale === 'zh'
          ? event.uncertainty.factors.blockingClutter.detailZh
          : event.uncertainty.factors.blockingClutter.detailEn,
    },
  ];

  const panelStyle = {
    '--dossier-accent': tierColor,
  } as CSSProperties;

  const eventKindText = formatEventKind(event.geometry.kind, locale);
  const shortDateText = formatShortDateLabel(event.geometry.dateISO, locale);
  const targetVerificationLine =
    locale === 'zh'
      ? `${t.dossier.targetValidPrefix}${eventKindText} ${event.geometry.localTimeStr} (${shortDateText})`
      : `${t.dossier.targetValidPrefix} ${eventKindText} ${event.geometry.localTimeStr} (${shortDateText})`;
  const targetUtcText = formatUtcTarget(event.geometry.eventTimestampMs);

  const sourceBadgeText = (() => {
    if (!source) return null;
    if (source === 'snapshot' && snapshotSlotLabel) {
      return `${formatForecastSource(source, locale)} · ${snapshotSlotLabel}`;
    }
    if (source === 'regional_proxy' && proxyReference) {
      return `${formatForecastSource(source, locale)} · ~${Math.max(1, Math.round(proxyReference.distanceKm))} km`;
    }
    return formatForecastSource(source, locale);
  })();

  const sourceBaseTooltip = (() => {
    switch (source) {
      case 'snapshot':
        return t.source.snapshotTooltip;
      case 'cached_live':
        return t.source.cachedLiveTooltip;
      case 'live_lite':
        return t.source.liveLiteTooltip;
      case 'regional_proxy':
        return proxyReference
          ? formatProxyExplanation(proxyReference, locale)
          : t.source.proxyTooltip;
      default:
        return t.source.liveTooltip;
    }
  })();

  const sourceBadgeTooltip =
    typeof generatedAtMs === 'number' && Number.isFinite(generatedAtMs)
      ? `${sourceBaseTooltip} (${t.source.generatedPrefix}: ${formatUtcTarget(generatedAtMs)})`
      : sourceBaseTooltip;

  const showProxyBanner = source === 'regional_proxy' && proxyReference != null;
  const showCompanionCompare =
    (source === 'live_lite' || source === 'cached_live') &&
    !alternateEvent &&
    typeof onLoadCompanionModel === 'function';

  return (
    <aside
      id="forecast-dossier-panel"
      className="dossier-panel"
      style={panelStyle}
      aria-label={t.dossier.eyebrow}
    >
      {/* 1. Hero Readout */}
      <div className="dossier-section">
        <div className="dossier-hero-top">
          <span className="dossier-event-stamp">
            {isSunrise ? <Sunrise size={14} /> : <Sunset size={14} />}
            <span>
              {formatDayLabel(event.geometry.dayIndex, event.geometry.dateISO, locale)} ·{' '}
              {eventKindText} {event.geometry.localTimeStr}
            </span>
          </span>
          <span className="dossier-tier-tag" title={`${tierInfo.label} (${tierInfo.range})`}>
            <span>{tierInfo.label}</span>
          </span>
        </div>

        <div id="dossier-target-verification" className="dossier-verify-bar">
          <span
            className="dossier-verify-line"
            title={`${t.dossier.targetUtcLabel}: ${targetUtcText}`}
          >
            <Clock size={12} aria-hidden="true" />
            <span>{targetVerificationLine}</span>
          </span>

          {source && sourceBadgeText ? (
            <span
              id="dossier-source-badge"
              className={`dossier-source-badge dossier-source-badge--${source} source-pill ${getSourcePillModifier(source)}`}
              title={sourceBadgeTooltip}
            >
              {source === 'snapshot' ? (
                <Database size={11} aria-hidden="true" />
              ) : source === 'regional_proxy' ? (
                <Compass size={11} aria-hidden="true" />
              ) : (
                <Radio size={11} aria-hidden="true" />
              )}
              <span>{sourceBadgeText}</span>
            </span>
          ) : null}
        </div>

        {showProxyBanner && proxyReference ? (
          <div id="dossier-proxy-banner" className="dossier-proxy-callout" role="note">
            <div className="dossier-proxy-callout-head">
              <span className="dossier-proxy-callout-title">
                <Compass size={13} aria-hidden="true" />
                <span>{t.dossier.proxyCalloutTitle}</span>
              </span>
              <span className="dossier-proxy-callout-station mono">
                {formatProxyStationName(proxyReference, locale)} · ~
                {Math.max(1, Math.round(proxyReference.distanceKm))} km
              </span>
            </div>
            <p className="dossier-proxy-callout-body">
              {formatProxyExplanation(proxyReference, locale)}
            </p>
            {onRequestExactLive ? (
              <div className="dossier-proxy-callout-actions">
                <button
                  id="dossier-fetch-exact-btn"
                  type="button"
                  className="dossier-action-btn"
                  disabled={Boolean(loadingLiveAction)}
                  onClick={onRequestExactLive}
                >
                  {loadingLiveAction ? (
                    <Loader2 size={12} className="obs-spin" aria-hidden="true" />
                  ) : (
                    <Radio size={12} aria-hidden="true" />
                  )}
                  <span>
                    {loadingLiveAction
                      ? t.dossier.fetchingExactLiveBtn
                      : t.dossier.fetchExactLiveBtn}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="dossier-hero-metrics">
          <div className="dossier-score-block">
            <span className="dossier-vividness-value">
              {event.vividnessIndex.toFixed(2)}
            </span>
            <div className="dossier-vividness-meta">
              <span className="dossier-vividness-label">{t.dossier.vividnessLabel}</span>
              <span className="dossier-vividness-scale">
                {tierInfo.range} · {t.dossier.vividnessScaleHint}
              </span>
            </div>
          </div>

          <div className="dossier-prob-block">
            <span className="dossier-prob-value">{Math.round(event.probabilityPct)}%</span>
            <span className="dossier-prob-label">{t.dossier.probabilityLabel}</span>
          </div>
        </div>

        <div
          className="dossier-spectrum-bar"
          style={{ background: buildSpectrumGradient(event.colorStripHex) }}
          aria-hidden="true"
        />

        <div className="dossier-raw-row">
          <span>
            {t.dossier.rawScoreLabel}: {event.rawVividnessIndex.toFixed(2)}
          </span>
          <span
            className={`dossier-penalty${
              hazePenaltyRounded >= 25 ? ' dossier-penalty--high' : ''
            }`}
          >
            {hazePenaltyRounded > 0
              ? `${t.dossier.hazePenaltyLabel} −${hazePenaltyRounded}%`
              : t.dossier.noHazePenalty}
          </span>
        </div>

        <p className="dossier-verdict">{verdict}</p>
      </div>

      {/* 2. Dual-Model Spread Pill or On-Demand Companion Model Trigger */}
      {modelSpread && alternateEvent ? (
        <div className="dossier-inline-band" aria-label={t.dossier.modelAgreementLabel}>
          <div className="dossier-band-left">
            <span
              className={`agreement-pill agreement-pill--${modelSpread.status}`}
            >
              {modelSpread.status === 'high'
                ? t.dossier.agreementHigh
                : modelSpread.status === 'moderate'
                  ? t.dossier.agreementModerate
                  : t.dossier.agreementDivergent}
            </span>
            <span>{t.dossier.modelAgreementLabel}</span>
          </div>
          <div className="dossier-band-right">
            <span>
              {formatModelTag(event.model)} {event.vividnessIndex.toFixed(2)}{' '}
              {t.dossier.vsModel} {formatModelTag(alternateEvent.model)}{' '}
              {alternateEvent.vividnessIndex.toFixed(2)}
            </span>
          </div>
        </div>
      ) : showCompanionCompare ? (
        <div
          className="dossier-inline-band dossier-companion-band"
          aria-label={t.dossier.modelAgreementLabel}
        >
          <div className="dossier-band-left">
            <span className="mono">{formatModelTag(event.model)}</span>
            <span>· {t.dossier.singleModelNote}</span>
          </div>
          <div className="dossier-band-right">
            <button
              id="dossier-load-alt-btn"
              type="button"
              className="dossier-action-btn dossier-action-btn--subtle"
              disabled={Boolean(loadingLiveAction)}
              onClick={onLoadCompanionModel}
            >
              {loadingLiveAction ? (
                <Loader2 size={12} className="obs-spin" aria-hidden="true" />
              ) : (
                <Layers size={12} aria-hidden="true" />
              )}
              <span>
                {loadingLiveAction
                  ? t.dossier.loadingCompanionModel
                  : event.model === 'gfs'
                    ? t.dossier.compareWithEcmwf
                    : t.dossier.compareWithGfs}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {/* 3. Windy Live Picker Readout */}
      {pickerTelemetry ? (
        <div className="dossier-inline-band" aria-label={t.dossier.pickerTitle}>
          <div className="dossier-band-left">
            <Crosshair size={13} />
            <span>
              {t.dossier.pickerTitle} · {pickerTelemetry.overlay}
            </span>
          </div>
          <div className="dossier-band-right">
            <span>{pickerTelemetry.formattedValue}</span>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>
              ({pickerTelemetry.lat.toFixed(2)}°, {pickerTelemetry.lon.toFixed(2)}°)
            </span>
          </div>
        </div>
      ) : null}

      {/* 4. Core Atmospheric Telemetry 2-Column Grid */}
      <div className="dossier-section">
        <div className="dossier-section-head">
          <h3 className="dossier-section-title">{t.dossier.telemetryTitle}</h3>
          <span className="section-eyebrow">
            {formatModelTag(event.model)} · CAMS
          </span>
        </div>

        <dl className="dossier-telemetry-grid">
          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.glowWindowLabel}</dt>
            <dd className="telemetry-value">
              {event.shootBrief.windowStartClock} – {event.shootBrief.windowEndClock}
            </dd>
            <dd className="telemetry-sub">
              {t.dossier.peakTag} {event.shootBrief.peakClock} ·{' '}
              {Math.round(event.shootBrief.durationMin)} {t.dossier.durationMinUnit}
            </dd>
          </div>

          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.solarGeometryLabel}</dt>
            <dd className="telemetry-value">
              {event.geometry.azimuthDeg.toFixed(1)}° {event.geometry.compassDir}
            </dd>
            <dd className="telemetry-sub">
              v = {event.geometry.linearSpeedKmMin.toFixed(1)} {t.dossier.solarSpeedUnit}
            </dd>
          </div>

          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.cloudBaseLabel}</dt>
            <dd className="telemetry-value">
              {event.clouds.cloudBaseKm.toFixed(1)} km →{' '}
              {event.clouds.equivalentCloudBaseKm.toFixed(1)} km
            </dd>
            <dd className="telemetry-sub">
              {phaseLabel}
              {event.clouds.cloudBaseTempC !== null
                ? ` · ${event.clouds.cloudBaseTempC.toFixed(0)}°C`
                : ''}
            </dd>
          </div>

          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.penetrationLabel}</dt>
            <dd className="telemetry-value">
              {Math.round(event.clouds.maxPenetrationKm)} km
            </dd>
            <dd className="telemetry-sub">
              {t.dossier.edgeDistanceLabel}:{' '}
              {event.clouds.cloudEdgeDistanceKm !== null
                ? `${Math.round(event.clouds.cloudEdgeDistanceKm)} km`
                : t.dossier.openHorizon}
            </dd>
          </div>

          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.cloudCoverLabel}</dt>
            <dd className="telemetry-value">
              {Math.round(event.clouds.localCloudCoverPct)}% /{' '}
              {Math.round(event.clouds.blockingCloudPct)}%
            </dd>
            <dd className="telemetry-sub" title={genusInfo.opticalNote}>
              {genusInfo.code} · {genusInfo.name}
            </dd>
          </div>

          <div className="telemetry-cell">
            <dt className="telemetry-label">{t.dossier.aerosolLabel}</dt>
            <dd className="telemetry-value">
              {event.aerosol.localAod550.toFixed(2)} · {aodInfo.label}
            </dd>
            <dd className="telemetry-sub">
              {t.dossier.opticalHorizonSub}{' '}
              {event.aerosol.equivalentSurfaceHeightKm.toFixed(2)} km
            </dd>
          </div>
        </dl>
      </div>

      {/* 5. Secondary Optical Phenomena */}
      <div className="dossier-section">
        <div className="dossier-section-head">
          <h3 className="dossier-section-title">{t.dossier.phenomenaTitle}</h3>
        </div>

        {event.phenomena.length > 0 ? (
          <ul className="phenomena-list">
            {event.phenomena.map((item) => (
              <li
                key={item.id}
                className={`phenomenon-item${
                  item.likelihood === 'moderate' ? ' phenomenon-item--moderate' : ''
                }`}
              >
                <div className="phenomenon-head">
                  <span className="phenomenon-title">
                    {formatPhenomenonTitle(item.id, locale)}
                  </span>
                  <span className="phenomenon-likelihood">
                    {item.likelihood === 'high'
                      ? t.dossier.likelihoodHigh
                      : t.dossier.likelihoodModerate}
                  </span>
                </div>
                <p className="phenomenon-reason">
                  {locale === 'zh' ? item.reasonZh : item.reasonEn}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="phenomena-empty">{t.dossier.phenomenaEmpty}</p>
        )}
      </div>

      {/* 6. 4-Factor Forecast Uncertainty */}
      <div className="dossier-section">
        <div className="dossier-section-head">
          <h3 className="dossier-section-title">{t.dossier.uncertaintyTitle}</h3>
          <span
            className={`uncertainty-badge uncertainty-badge--${event.uncertainty.overall}`}
          >
            {formatUncertaintyLevel(event.uncertainty.overall, locale)}
          </span>
        </div>

        <div className="uncertainty-rows">
          {uncertaintyFactors.map((factor) => (
            <div key={factor.key} className="uncertainty-row">
              <div className="uncertainty-row-top">
                <span className="uncertainty-name">{factor.name}</span>
                <span className="uncertainty-metric">{factor.metric}</span>
              </div>
              <div className="uncertainty-bar-track" aria-hidden="true">
                <div
                  className={`uncertainty-bar-fill uncertainty-bar-fill--${factor.level}`}
                />
              </div>
              <p className="uncertainty-detail">{factor.detail}</p>
            </div>
          ))}
        </div>
      </div>

      {/* 7. Photographer Field Brief */}
      <div className="dossier-section">
        <div className="dossier-section-head">
          <h3 className="dossier-section-title">{t.dossier.fieldBriefTitle}</h3>
        </div>

        <dl className="brief-grid">
          <div className="brief-item">
            <dt className="brief-label">{t.dossier.arrivalLabel}</dt>
            <dd className="brief-val">{event.shootBrief.recommendedArrivalClock}</dd>
          </div>

          <div className="brief-item">
            <dt className="brief-label">{t.dossier.bearingLabel}</dt>
            <dd className="brief-val">
              {Math.round(event.shootBrief.bearingDeg)}° {event.shootBrief.compassDir}
            </dd>
          </div>

          <div className="brief-item">
            <dt className="brief-label">{t.dossier.goldenHourLabel}</dt>
            <dd className="brief-val">
              {event.geometry.goldenHourStartStr}–{event.geometry.goldenHourEndStr}
            </dd>
          </div>

          <div className="brief-item">
            <dt className="brief-label">{t.dossier.blueHourLabel}</dt>
            <dd className="brief-val">
              {event.geometry.blueHourStartStr}–{event.geometry.blueHourEndStr}
            </dd>
          </div>
        </dl>

        <div className="brief-tip">
          <span className="brief-tip-label">{t.dossier.cameraGuidanceLabel}</span>
          <p>{cameraTip}</p>
        </div>

        <button
          id="dossier-methodology-link"
          type="button"
          className="dossier-method-trigger"
          onClick={onOpenMethodology}
        >
          <BookOpen size={13} />
          <span>{t.dossier.methodologyLink}</span>
        </button>
      </div>
    </aside>
  );
}
