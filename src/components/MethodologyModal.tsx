import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { Locale } from '../engine/types';
import {
  AOD_GRADE_ROWS,
  CLOUD_GENERA_RANKED,
  VIVIDNESS_TIERS_ORDERED,
  formatAodGrade,
  formatCloudGenus,
  formatTierLabel,
  getStrings,
  getTierColorVar,
} from '../i18n/translations';

export interface MethodologyModalProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
}

export function MethodologyModal({ open, locale, onClose }: MethodologyModalProps) {
  const t = getStrings(locale);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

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
    closeBtnRef.current?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      id="methodology-modal-backdrop"
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="methodology-modal"
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="methodology-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="section-eyebrow">{t.methodology.eyebrow}</span>
            <h2 id="methodology-modal-title" className="modal-title">
              {t.methodology.title}
            </h2>
            <p className="modal-subtitle">{t.methodology.subtitle}</p>
          </div>
          <button
            ref={closeBtnRef}
            id="methodology-close-btn"
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label={t.methodology.closeBtn}
            title={t.methodology.closeBtn}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Section 1: Core Geometric & Radiative Equations */}
          <section className="method-section">
            <h3 className="method-section-title">{t.methodology.sectionPhysicsTitle}</h3>
            <p className="method-lead">{t.methodology.sectionPhysicsLead}</p>

            <div className="method-equations">
              {t.methodology.equations.map((eq) => (
                <div key={eq.symbol} className="method-eq-row">
                  <div className="method-eq-symbol">{eq.symbol}</div>
                  <div className="method-eq-body">
                    <div className="method-eq-title">{eq.title}</div>
                    <code className="method-eq-formula">{eq.formula}</code>
                    <p className="method-eq-desc">{eq.explanation}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Section 2: SunsetBot 9-Tier Vividness Index Table */}
          <section className="method-section">
            <h3 className="method-section-title">{t.methodology.sectionTiersTitle}</h3>
            <p className="method-lead">{t.methodology.sectionTiersLead}</p>

            <div className="obs-table-wrap">
              <table className="obs-table">
                <thead>
                  <tr>
                    <th>{t.methodology.colTier}</th>
                    <th>{t.methodology.colRange}</th>
                    <th>{t.methodology.colAppearance}</th>
                  </tr>
                </thead>
                <tbody>
                  {VIVIDNESS_TIERS_ORDERED.map((tier) => {
                    const info = formatTierLabel(tier, locale);
                    const color = getTierColorVar(tier);
                    return (
                      <tr key={tier}>
                        <td>
                          <span className="tier-swatch-cell">
                            <span
                              className="tier-swatch-dot"
                              style={{ background: color }}
                              aria-hidden="true"
                            />
                            <span>{info.label}</span>
                          </span>
                        </td>
                        <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                          {info.range}
                        </td>
                        <td>{t.methodology.tierAppearances[tier]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 3: CAMS 550nm AOD Transparency Table */}
          <section className="method-section">
            <h3 className="method-section-title">{t.methodology.sectionAodTitle}</h3>
            <p className="method-lead">{t.methodology.sectionAodLead}</p>

            <div className="obs-table-wrap">
              <table className="obs-table">
                <thead>
                  <tr>
                    <th>{t.methodology.colAodRange}</th>
                    <th>{t.methodology.colAodGrade}</th>
                    <th>{t.methodology.colAodEffect}</th>
                  </tr>
                </thead>
                <tbody>
                  {AOD_GRADE_ROWS.map((row) => {
                    const gradeInfo = formatAodGrade(row.grade, locale);
                    return (
                      <tr key={row.grade}>
                        <td className="mono" style={{ whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>
                          {row.range}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontWeight: 600, color: 'var(--text-primary)' }}>
                          {gradeInfo.label}
                        </td>
                        <td>{gradeInfo.desc}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 4: WMO Cloud Genus Optical Ranking & Windy Tips */}
          <section className="method-section">
            <h3 className="method-section-title">{t.methodology.sectionCloudTitle}</h3>
            <p className="method-lead">{t.methodology.sectionCloudLead}</p>

            <div className="obs-table-wrap">
              <table className="obs-table">
                <thead>
                  <tr>
                    <th>{t.methodology.colCloudCode}</th>
                    <th>{t.methodology.colCloudName}</th>
                    <th>{t.methodology.colCloudOptics}</th>
                  </tr>
                </thead>
                <tbody>
                  {CLOUD_GENERA_RANKED.map((genus) => {
                    const info = formatCloudGenus(genus, locale);
                    return (
                      <tr key={genus}>
                        <td className="mono" style={{ fontWeight: 600, color: 'var(--accent-amber)' }}>
                          {info.code}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-primary)' }}>
                          {info.name}
                        </td>
                        <td>{info.opticalNote}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="method-tips-box">
              <h4 className="method-tips-title">{t.methodology.windyTipsTitle}</h4>
              <ul className="method-tips-list">
                {t.methodology.windyTips.map((tip, idx) => (
                  <li key={idx}>{tip}</li>
                ))}
              </ul>
            </div>
          </section>

          {/* Section 5: Data Sources & Attribution */}
          <section className="method-section">
            <h3 className="method-section-title">{t.methodology.sectionAttributionTitle}</h3>
            <p className="method-attribution">
              {t.methodology.attributionBody}{' '}
              <a
                href="https://sunsetbot.top/halo/"
                target="_blank"
                rel="noopener noreferrer"
              >
                sunsetbot.top/halo/
              </a>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
