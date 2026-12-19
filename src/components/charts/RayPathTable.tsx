import { useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { GitCompareArrows, Sunrise, Sunset, Table2 } from 'lucide-react';
import type { AtmosphericColumn, EventForecast, Locale } from '../../engine/types';
import {
  clamp,
  finiteOr,
  formatCoordPair,
  getAodGradeMeta,
  getVividnessTierLabel,
} from './chartUtils';
import './charts.css';

export interface RayPathTableProps {
  event: EventForecast;
  allEvents: EventForecast[];
  alternateEvents?: EventForecast[];
  locale: Locale;
  onSelectEventId: (eventId: string) => void;
}

type TelemetryTab = 'samples' | 'comparison';

interface ComparisonRow {
  primaryEvent: EventForecast;
  gfs: EventForecast | null;
  ecmwf: EventForecast | null;
  deltaVividness: number | null;
  deltaProbPct: number | null;
  agreement: 'high' | 'moderate' | 'low' | 'single';
}

function getDayLabel(dayIndex: 0 | 1 | 2, locale: Locale): string {
  if (locale === 'zh') {
    if (dayIndex === 0) return '今日';
    if (dayIndex === 1) return '明日';
    return '后日';
  }
  if (dayIndex === 0) return 'Today';
  if (dayIndex === 1) return 'Tomorrow';
  return 'Day +2';
}

function getKindLabel(kind: 'sunrise' | 'sunset', locale: Locale): string {
  if (locale === 'zh') return kind === 'sunrise' ? '日出' : '日落';
  return kind === 'sunrise' ? 'Sunrise' : 'Sunset';
}

export function RayPathTable({
  event,
  allEvents,
  alternateEvents,
  locale,
  onSelectEventId,
}: RayPathTableProps) {
  const [activeTab, setActiveTab] = useState<TelemetryTab>('samples');
  const isZh = locale === 'zh';

  // Sort columns along solar azimuth (-100..+650 km)
  const columns = useMemo<AtmosphericColumn[]>(() => {
    return [...event.columns].sort((a, b) => a.distanceKm - b.distanceKm);
  }, [event.columns]);

  // Identify cloud-edge row closest to detected cloudEdgeDistanceKm
  const cloudEdgeDist = useMemo<number | null>(() => {
    const target = event.clouds.cloudEdgeDistanceKm;
    if (target === null || !Number.isFinite(target) || columns.length === 0) {
      return null;
    }
    let bestCol: AtmosphericColumn | null = null;
    let bestDiff = Infinity;
    for (const col of columns) {
      const diff = Math.abs(col.distanceKm - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestCol = col;
      }
    }
    return bestCol && bestDiff <= 35 ? bestCol.distanceKm : null;
  }, [event.clouds.cloudEdgeDistanceKm, columns]);

  // Build GFS vs ECMWF comparison rows across all 6 events
  const comparisonRows = useMemo<ComparisonRow[]>(() => {
    const alts = alternateEvents ?? [];
    return allEvents.map((ev) => {
      const mate =
        alts.find((a) => a.id === ev.id) ??
        alts.find(
          (a) =>
            a.geometry.dayIndex === ev.geometry.dayIndex &&
            a.geometry.kind === ev.geometry.kind,
        ) ??
        null;

      const gfs = ev.model === 'gfs' ? ev : mate?.model === 'gfs' ? mate : null;
      const ecmwf =
        ev.model === 'ecmwf' ? ev : mate?.model === 'ecmwf' ? mate : null;

      if (gfs && ecmwf) {
        const dv = Math.abs(
          finiteOr(gfs.vividnessIndex, 0) - finiteOr(ecmwf.vividnessIndex, 0),
        );
        const dp = Math.abs(
          finiteOr(gfs.probabilityPct, 0) - finiteOr(ecmwf.probabilityPct, 0),
        );
        const agreement =
          dv <= 0.25 && dp <= 15
            ? 'high'
            : dv <= 0.55 && dp <= 30
              ? 'moderate'
              : 'low';
        return {
          primaryEvent: ev,
          gfs,
          ecmwf,
          deltaVividness: dv,
          deltaProbPct: dp,
          agreement,
        };
      }

      return {
        primaryEvent: ev,
        gfs,
        ecmwf,
        deltaVividness: null,
        deltaProbPct: null,
        agreement: 'single',
      };
    });
  }, [allEvents, alternateEvents]);

  const hasDualModels = comparisonRows.some((r) => r.gfs && r.ecmwf);

  const handleRowKeyDown = (
    e: ReactKeyboardEvent<HTMLTableRowElement>,
    eventId: string,
  ) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectEventId(eventId);
    }
  };

  return (
    <section
      className="rs-chart-card"
      aria-label={isZh ? '太阳方位采样与双模式对比数据' : 'Ray-path telemetry and dual-model comparison'}
    >
      <header className="rs-chart-header">
        <div className="rs-chart-title-group">
          <div className="rs-chart-title-row">
            {activeTab === 'samples' ? (
              <Table2 size={15} color="var(--accent-cyan)" aria-hidden="true" />
            ) : (
              <GitCompareArrows size={15} color="var(--accent-amber)" aria-hidden="true" />
            )}
            <h3 className="rs-chart-title">
              {activeTab === 'samples'
                ? isZh
                  ? '太阳方位光路采样表'
                  : 'Solar Ray-Path Telemetry Samples'
                : isZh
                  ? 'GFS vs ECMWF 三日双模式对比'
                  : 'GFS vs ECMWF 3-Day Model Comparison'}
            </h3>
            <span className="rs-chart-eyebrow">
              {activeTab === 'samples'
                ? `${columns.length} ${isZh ? '采样点' : 'PTS'} · ${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir}`
                : `${comparisonRows.length} ${isZh ? '场次' : 'EVENTS'}`}
            </span>
          </div>
          <div className="rs-chart-subtitle">
            {activeTab === 'samples' ? (
              <span>
                {isZh
                  ? '沿太阳方位 -100 至 +650 km 采样 · 高亮观测点、云边及低云遮挡区'
                  : 'Sampled -100 to +650 km along solar azimuth · Highlights observer, cloud edge & blocking'}
              </span>
            ) : (
              <span>
                {isZh
                  ? '点击任意场次行快速切换预报视图'
                  : 'Click any forecast row to switch active sunrise/sunset event'}
              </span>
            )}
          </div>
        </div>

        <div className="rs-chart-controls">
          <div
            className="rs-segmented"
            role="tablist"
            aria-label={isZh ? '遥测数据视图切换' : 'Telemetry view tabs'}
          >
            <button
              type="button"
              role="tab"
              className="rs-segmented-btn"
              aria-selected={activeTab === 'samples'}
              onClick={() => setActiveTab('samples')}
            >
              <Table2 size={13} aria-hidden="true" />
              {isZh ? `太阳方位采样点 (${columns.length})` : `Ray-Path Samples (${columns.length})`}
            </button>
            <button
              type="button"
              role="tab"
              className="rs-segmented-btn"
              aria-selected={activeTab === 'comparison'}
              onClick={() => setActiveTab('comparison')}
            >
              <GitCompareArrows size={13} aria-hidden="true" />
              {isZh ? 'GFS vs ECMWF 对比' : 'GFS vs ECMWF'}
            </button>
          </div>
        </div>
      </header>

      {/* TAB 1: Solar Ray-Path Samples */}
      {activeTab === 'samples' && (
        <>
          {columns.length === 0 ? (
            <div className="rs-empty-state">
              {isZh ? '暂无太阳方位采样数据' : 'No solar ray-path samples available'}
            </div>
          ) : (
            <div className="rs-table-scroll">
              <table className="rs-data-table">
                <thead>
                  <tr>
                    <th>{isZh ? '方位距离 (km)' : 'Distance (km)'}</th>
                    <th>{isZh ? '采样经纬度' : 'Coordinates'}</th>
                    <th>{isZh ? '云量 高 / 中 / 低 (%)' : 'Cloud High / Mid / Low (%)'}</th>
                    <th>{isZh ? '550nm AOD' : '550nm AOD'}</th>
                    <th>{isZh ? '沙尘 (µg/m³)' : 'Dust (µg/m³)'}</th>
                    <th>{isZh ? '能见度 (km)' : 'Visibility (km)'}</th>
                  </tr>
                </thead>
                <tbody>
                  {columns.map((col) => {
                    const isObserver = Math.abs(col.distanceKm) < 1e-3;
                    const isEdge =
                      cloudEdgeDist !== null &&
                      Math.abs(col.distanceKm - cloudEdgeDist) < 1e-3;
                    const isBlocking =
                      !isObserver &&
                      col.distanceKm > 0 &&
                      col.distanceKm <= 500 &&
                      (col.cloudLow >= 55 ||
                        (col.cloudMid >= 72 && col.distanceKm >= 100));

                    const rowClass = isObserver
                      ? 'rs-row-observer'
                      : isBlocking
                        ? 'rs-row-blocking'
                        : isEdge
                          ? 'rs-row-edge'
                          : undefined;

                    const aodMeta = getAodGradeMeta(col.aod550, locale);
                    const highPct = clamp(Math.round(finiteOr(col.cloudHigh, 0)), 0, 100);
                    const midPct = clamp(Math.round(finiteOr(col.cloudMid, 0)), 0, 100);
                    const lowPct = clamp(Math.round(finiteOr(col.cloudLow, 0)), 0, 100);
                    const visKm = Math.max(0, finiteOr(col.visibilityM, 0) / 1000);
                    const dustVal = Math.max(0, finiteOr(col.dustUgM3, 0));

                    return (
                      <tr key={col.distanceKm} className={rowClass}>
                        <td className="rs-mono">
                          <span
                            style={{
                              fontWeight: isObserver ? 700 : 500,
                              color: isObserver
                                ? 'var(--accent-amber)'
                                : 'var(--text-primary)',
                            }}
                          >
                            {col.distanceKm > 0 ? `+${col.distanceKm}` : col.distanceKm} km
                          </span>
                          {isObserver && (
                            <span className="rs-tag rs-tag--obs">
                              {isZh ? '观测点' : 'OBS'}
                            </span>
                          )}
                          {isEdge && (
                            <span className="rs-tag rs-tag--edge">
                              {isZh ? '云边' : 'EDGE'}
                            </span>
                          )}
                          {isBlocking && (
                            <span className="rs-tag rs-tag--block">
                              {isZh ? '遮挡' : 'BLOCK'}
                            </span>
                          )}
                        </td>

                        <td className="rs-mono" style={{ color: 'var(--text-secondary)' }}>
                          {formatCoordPair(col.lat, col.lon)}
                        </td>

                        <td>
                          <div className="rs-cloud-triple">
                            <div className="rs-cloud-slot" title={isZh ? '高云' : 'High cloud'}>
                              <span
                                className={`rs-cloud-num ${
                                  highPct < 5 ? 'rs-cloud-num--dim' : ''
                                }`}
                              >
                                H {highPct}%
                              </span>
                              <div className="rs-micro-track">
                                <div
                                  className="rs-micro-fill"
                                  style={{
                                    width: `${highPct}%`,
                                    background: 'var(--accent-cyan)',
                                  }}
                                />
                              </div>
                            </div>

                            <div className="rs-cloud-slot" title={isZh ? '中云' : 'Mid cloud'}>
                              <span
                                className={`rs-cloud-num ${
                                  midPct < 5 ? 'rs-cloud-num--dim' : ''
                                }`}
                              >
                                M {midPct}%
                              </span>
                              <div className="rs-micro-track">
                                <div
                                  className="rs-micro-fill"
                                  style={{
                                    width: `${midPct}%`,
                                    background: 'hsl(206, 52%, 58%)',
                                  }}
                                />
                              </div>
                            </div>

                            <div className="rs-cloud-slot" title={isZh ? '低云' : 'Low cloud'}>
                              <span
                                className={`rs-cloud-num ${
                                  lowPct < 5 ? 'rs-cloud-num--dim' : ''
                                }`}
                              >
                                L {lowPct}%
                              </span>
                              <div className="rs-micro-track">
                                <div
                                  className="rs-micro-fill"
                                  style={{
                                    width: `${lowPct}%`,
                                    background:
                                      lowPct >= 55
                                        ? 'var(--accent-vermilion)'
                                        : 'var(--accent-ochre)',
                                  }}
                                />
                              </div>
                            </div>
                          </div>
                        </td>

                        <td>
                          <span
                            className="rs-aod-pill"
                            style={{ color: aodMeta.color, background: aodMeta.bg }}
                            title={aodMeta.label}
                          >
                            {finiteOr(col.aod550, 0).toFixed(2)}
                            <span style={{ opacity: 0.85, fontSize: '0.66rem' }}>
                              {aodMeta.label}
                            </span>
                          </span>
                        </td>

                        <td
                          className="rs-mono"
                          style={{
                            color:
                              dustVal >= 80
                                ? 'var(--accent-vermilion)'
                                : dustVal >= 35
                                  ? 'var(--accent-amber)'
                                  : 'var(--text-secondary)',
                          }}
                        >
                          {dustVal.toFixed(0)}
                        </td>

                        <td
                          className="rs-mono"
                          style={{
                            color:
                              visKm < 10
                                ? 'var(--accent-vermilion)'
                                : visKm >= 24
                                  ? 'var(--accent-emerald)'
                                  : 'var(--text-primary)',
                          }}
                        >
                          {visKm.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="rs-table-note">
            <span>
              {isZh
                ? 'AOD 颜色分级遵循 SunsetBot 表 2.3 (550nm 气溶胶光学厚度)'
                : '550nm AOD color grades follow SunsetBot Table 2.3 optical clarity scale'}
            </span>
            <span className="rs-mono">
              {isZh ? '最大透光距' : 'Max Ray Penetration'}:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {Math.round(finiteOr(event.clouds.maxPenetrationKm, 0))} km
              </strong>
            </span>
          </div>
        </>
      )}

      {/* TAB 2: Dual-Model 3-Day Comparison */}
      {activeTab === 'comparison' && (
        <>
          {comparisonRows.length === 0 ? (
            <div className="rs-empty-state">
              {isZh ? '暂无多日预报场次' : 'No forecast events available'}
            </div>
          ) : (
            <div className="rs-table-scroll">
              <table className="rs-data-table">
                <thead>
                  <tr>
                    <th>{isZh ? '预报场次' : 'Event'}</th>
                    <th>
                      GFS {event.model === 'gfs' ? (isZh ? '(当前)' : '(Active)') : ''}
                    </th>
                    <th>
                      ECMWF {event.model === 'ecmwf' ? (isZh ? '(当前)' : '(Active)') : ''}
                    </th>
                    <th>{isZh ? '云底 h_CB (GFS / EC)' : 'Cloud Base (GFS / EC)'}</th>
                    <th>{isZh ? 'AOD-550 (GFS / EC)' : 'AOD-550 (GFS / EC)'}</th>
                    <th>{isZh ? '模式一致性' : 'Agreement'}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisonRows.map((row) => {
                    const ev = row.primaryEvent;
                    const isSelected = ev.id === event.id;
                    const kindLabel = getKindLabel(ev.geometry.kind, locale);
                    const dayLabel = getDayLabel(ev.geometry.dayIndex, locale);

                    return (
                      <tr
                        key={ev.id}
                        tabIndex={0}
                        aria-current={isSelected ? 'true' : undefined}
                        className={`rs-row-clickable ${isSelected ? 'rs-row-selected' : ''}`}
                        onClick={() => onSelectEventId(ev.id)}
                        onKeyDown={(e) => handleRowKeyDown(e, ev.id)}
                      >
                        <td>
                          <div className="rs-event-cell">
                            <span
                              className="rs-event-dot"
                              style={{ background: ev.peakColorHex || '#f7b045' }}
                            />
                            {ev.geometry.kind === 'sunrise' ? (
                              <Sunrise
                                size={14}
                                color="var(--accent-amber)"
                                aria-hidden="true"
                              />
                            ) : (
                              <Sunset
                                size={14}
                                color="var(--accent-vermilion)"
                                aria-hidden="true"
                              />
                            )}
                            <div>
                              <div className="rs-event-name">
                                {dayLabel} {kindLabel}
                              </div>
                              <div className="rs-event-meta">
                                {ev.geometry.dateISO} · {ev.geometry.localTimeStr}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* GFS Vividness & Prob */}
                        <td>
                          {row.gfs ? (
                            <div className="rs-model-cell">
                              <span className="rs-model-primary">
                                {finiteOr(row.gfs.vividnessIndex, 0).toFixed(2)}{' '}
                                <span
                                  style={{
                                    fontWeight: 500,
                                    fontSize: '0.7rem',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  {getVividnessTierLabel(row.gfs.tier, locale)}
                                </span>
                              </span>
                              <span className="rs-model-sub">
                                {Math.round(finiteOr(row.gfs.probabilityPct, 0))}%
                              </span>
                            </div>
                          ) : (
                            <span className="rs-mono" style={{ color: 'var(--text-muted)' }}>
                              —
                            </span>
                          )}
                        </td>

                        {/* ECMWF Vividness & Prob */}
                        <td>
                          {row.ecmwf ? (
                            <div className="rs-model-cell">
                              <span className="rs-model-primary">
                                {finiteOr(row.ecmwf.vividnessIndex, 0).toFixed(2)}{' '}
                                <span
                                  style={{
                                    fontWeight: 500,
                                    fontSize: '0.7rem',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  {getVividnessTierLabel(row.ecmwf.tier, locale)}
                                </span>
                              </span>
                              <span className="rs-model-sub">
                                {Math.round(finiteOr(row.ecmwf.probabilityPct, 0))}%
                              </span>
                            </div>
                          ) : (
                            <span className="rs-mono" style={{ color: 'var(--text-muted)' }}>
                              —
                            </span>
                          )}
                        </td>

                        {/* Cloud Base GFS / ECMWF */}
                        <td className="rs-mono" style={{ color: 'var(--text-secondary)' }}>
                          <span>
                            {row.gfs ? `${finiteOr(row.gfs.clouds.cloudBaseKm, 0).toFixed(1)}` : '—'}
                          </span>
                          <span style={{ color: 'var(--text-muted)', margin: '0 4px' }}>/</span>
                          <span>
                            {row.ecmwf
                              ? `${finiteOr(row.ecmwf.clouds.cloudBaseKm, 0).toFixed(1)}`
                              : '—'}
                          </span>
                          <span style={{ color: 'var(--text-muted)', marginLeft: 3 }}>km</span>
                        </td>

                        {/* AOD GFS / ECMWF */}
                        <td className="rs-mono" style={{ color: 'var(--text-secondary)' }}>
                          <span>
                            {row.gfs ? finiteOr(row.gfs.aerosol.localAod550, 0).toFixed(2) : '—'}
                          </span>
                          <span style={{ color: 'var(--text-muted)', margin: '0 4px' }}>/</span>
                          <span>
                            {row.ecmwf
                              ? finiteOr(row.ecmwf.aerosol.localAod550, 0).toFixed(2)
                              : '—'}
                          </span>
                        </td>

                        {/* Model Delta / Agreement Badge */}
                        <td>
                          {row.agreement === 'single' || row.deltaVividness === null ? (
                            <span className="rs-status-badge" style={{ color: 'var(--text-muted)' }}>
                              {isZh ? '单模式' : 'Single'}
                            </span>
                          ) : (
                            <span
                              className={`rs-agreement-badge rs-agreement-badge--${row.agreement}`}
                            >
                              Δ {row.deltaVividness.toFixed(2)} ·{' '}
                              {row.agreement === 'high'
                                ? isZh
                                  ? '高度一致'
                                  : 'High Match'
                                : row.agreement === 'moderate'
                                  ? isZh
                                    ? '轻度分歧'
                                    : 'Moderate'
                                  : isZh
                                    ? '明显分歧'
                                    : 'Divergent'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="rs-table-note">
            <span>
              {hasDualModels
                ? isZh
                  ? 'Δ 为 GFS 与 ECMWF 鲜艳度指数绝对差值；Δ≤0.25 表示双模式高置信度一致'
                  : 'Δ shows absolute Vividness spread between GFS & ECMWF; Δ ≤ 0.25 indicates high model agreement'
                : isZh
                  ? '当前仅加载单一数值模式；加载另一对比模式后将自动展示双模式差值'
                  : 'Showing active model only; load companion model data to display cross-model deltas'}
            </span>
            <span className="rs-mono" style={{ color: 'var(--text-muted)' }}>
              {isZh ? '点击行切换场次' : 'Click row to inspect'}
            </span>
          </div>
        </>
      )}
    </section>
  );
}

export default RayPathTable;
