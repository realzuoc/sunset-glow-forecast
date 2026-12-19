import type { CSSProperties } from 'react';
import { Sunrise, Sunset } from 'lucide-react';
import type { EventForecast, Locale } from '../engine/types';
import {
  formatCloudGenus,
  formatDayLabel,
  formatEventKind,
  formatTierLabel,
  getStrings,
  getTierColorVar,
} from '../i18n/translations';

export interface ForecastStripProps {
  events: EventForecast[];
  alternateEvents?: EventForecast[];
  selectedEventId: string;
  locale: Locale;
  loading: boolean;
  onSelectEvent: (eventId: string) => void;
}

function buildSpectrumGradient(colors: string[]): string {
  if (!colors || colors.length === 0) {
    return 'linear-gradient(90deg, hsl(218, 19%, 15%), hsl(218, 19%, 18%))';
  }
  if (colors.length === 1) {
    return colors[0];
  }
  return `linear-gradient(90deg, ${colors.join(', ')})`;
}

function findCompanionEvent(
  event: EventForecast,
  alternateEvents?: EventForecast[],
): EventForecast | undefined {
  if (!alternateEvents || alternateEvents.length === 0) return undefined;
  return (
    alternateEvents.find((alt) => alt.id === event.id) ??
    alternateEvents.find(
      (alt) =>
        alt.geometry.dayIndex === event.geometry.dayIndex &&
        alt.geometry.kind === event.geometry.kind,
    )
  );
}

const SKELETON_SLOTS = [0, 1, 2, 3, 4, 5] as const;

export function ForecastStrip({
  events,
  alternateEvents,
  selectedEventId,
  locale,
  loading,
  onSelectEvent,
}: ForecastStripProps) {
  const t = getStrings(locale);

  return (
    <section className="forecast-strip-section" aria-label={t.strip.sectionTitle}>
      <div className="forecast-strip-header">
        <div className="forecast-strip-title-group">
          <h2 className="section-heading">{t.strip.sectionTitle}</h2>
          <span className="section-subtitle">{t.strip.sectionSubtitle}</span>
        </div>
        {loading ? (
          <span className="section-eyebrow" role="status">
            {t.strip.loadingText}
          </span>
        ) : null}
      </div>

      {loading && events.length === 0 ? (
        <div className="forecast-strip-grid" aria-busy="true">
          {SKELETON_SLOTS.map((slot) => (
            <div key={slot} className="forecast-card forecast-card--skeleton" aria-hidden="true">
              <div className="forecast-card-top">
                <span className="skeleton-block" style={{ width: '58%', height: 12 }} />
                <span className="skeleton-block" style={{ width: '28%', height: 12 }} />
              </div>
              <div className="forecast-card-time-row">
                <span className="skeleton-block" style={{ width: '38%', height: 16 }} />
                <span className="skeleton-block" style={{ width: '32%', height: 12 }} />
              </div>
              <div className="forecast-card-score-row" style={{ marginTop: 4 }}>
                <span className="skeleton-block" style={{ width: '44%', height: 30 }} />
                <span className="skeleton-block" style={{ width: '34%', height: 24 }} />
              </div>
              <span className="skeleton-block" style={{ width: '100%', height: 7 }} />
              <div className="forecast-card-footer">
                <span className="skeleton-block" style={{ width: '48%', height: 12 }} />
                <span className="skeleton-block" style={{ width: '28%', height: 12 }} />
              </div>
            </div>
          ))}
        </div>
      ) : events.length === 0 ? (
        <div className="forecast-strip-empty">{t.strip.emptyText}</div>
      ) : (
        <div className="forecast-strip-grid" role="list">
          {events.map((event) => {
            const isSelected = event.id === selectedEventId;
            const tierInfo = formatTierLabel(event.tier, locale);
            const tierColor = getTierColorVar(event.tier);
            const genusInfo = formatCloudGenus(event.clouds.primaryGenus, locale);
            const companion = findCompanionEvent(event, alternateEvents);
            const delta = companion
              ? event.vividnessIndex - companion.vividnessIndex
              : null;
            const isDivergent = delta !== null && Math.abs(delta) >= 0.35;
            const isSunrise = event.geometry.kind === 'sunrise';

            const cardStyle = {
              '--card-accent': tierColor,
            } as CSSProperties;

            return (
              <button
                key={event.id}
                id={`forecast-card-${event.id}`}
                type="button"
                role="listitem"
                aria-pressed={isSelected}
                className={`forecast-card${isSelected ? ' forecast-card--active' : ''}`}
                style={cardStyle}
                onClick={() => onSelectEvent(event.id)}
              >
                <div className="forecast-card-top">
                  <span className="forecast-card-day">
                    {formatDayLabel(event.geometry.dayIndex, event.geometry.dateISO, locale)}
                  </span>
                  <span
                    className={`forecast-card-kind ${
                      isSunrise
                        ? 'forecast-card-kind--sunrise'
                        : 'forecast-card-kind--sunset'
                    }`}
                  >
                    {isSunrise ? <Sunrise size={12} /> : <Sunset size={12} />}
                    <span>{formatEventKind(event.geometry.kind, locale)}</span>
                  </span>
                </div>

                <div className="forecast-card-time-row">
                  <span className="forecast-card-clock">{event.geometry.localTimeStr}</span>
                  <span className="forecast-card-bearing">
                    {Math.round(event.geometry.azimuthDeg)}° {event.geometry.compassDir}
                  </span>
                </div>

                <div className="forecast-card-score-row">
                  <span className="forecast-card-vividness">
                    {event.vividnessIndex.toFixed(2)}
                  </span>
                  <div className="forecast-card-prob">
                    <span className="forecast-card-prob-val">
                      {Math.round(event.probabilityPct)}%
                    </span>
                    <span className="forecast-card-tier" title={tierInfo.label}>
                      {tierInfo.label}
                    </span>
                  </div>
                </div>

                <div
                  className="forecast-card-color-bar"
                  style={{ background: buildSpectrumGradient(event.colorStripHex) }}
                  aria-hidden="true"
                />

                <div className="forecast-card-footer">
                  <span className="forecast-card-meta-left">
                    <span className="forecast-card-genus" title={genusInfo.name}>
                      {event.clouds.primaryGenus}
                    </span>
                    <span>
                      {t.strip.aodShort} {event.aerosol.localAod550.toFixed(2)}
                    </span>
                  </span>

                  {delta !== null ? (
                    <span
                      className={`forecast-card-delta${
                        isDivergent ? ' forecast-card-delta--divergent' : ''
                      }`}
                      title={t.strip.deltaTooltip}
                    >
                      Δ{delta >= 0 ? '+' : ''}
                      {delta.toFixed(2)}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
