import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  BookOpen,
  Check,
  ExternalLink,
  Loader2,
  MapPin,
  RotateCcw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { Locale, LocationPoint, WeatherModel } from '../engine/types';
import { formatLocationDisplayName, getStrings } from '../i18n/translations';

export interface HeaderBarProps {
  location: LocationPoint;
  activeModel: WeatherModel;
  locale: Locale;
  loading: boolean;
  windyApiKey: string;
  presets: LocationPoint[];
  onSelectLocation: (loc: LocationPoint) => void;
  onChangeModel: (model: WeatherModel) => void;
  onChangeLocale: (locale: Locale) => void;
  onUpdateWindyKey: (key: string) => void;
  onOpenMethodology: () => void;
  onSearchLocations: (query: string, locale: Locale) => Promise<LocationPoint[]>;
}

function formatCoords(lat: number, lon: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latDir}, ${Math.abs(lon).toFixed(2)}°${lonDir}`;
}

function parseCoordinateQuery(raw: string): LocationPoint | null {
  const match = raw
    .trim()
    .match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number.parseFloat(match[1]);
  const lon = Number.parseFloat(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    name: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
    nameZh: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
    lat,
    lon,
  };
}

function isSamePreset(a: LocationPoint, b: LocationPoint): boolean {
  return Math.abs(a.lat - b.lat) < 0.03 && Math.abs(a.lon - b.lon) < 0.03;
}

export function HeaderBar({
  location,
  activeModel,
  locale,
  loading,
  windyApiKey,
  presets,
  onSelectLocation,
  onChangeModel,
  onChangeLocale,
  onUpdateWindyKey,
  onOpenMethodology,
  onSearchLocations,
}: HeaderBarProps) {
  const t = getStrings(locale);

  // Search state
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LocationPoint[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchRequestIdRef = useRef(0);

  // Geolocation state
  const [locating, setLocating] = useState(false);
  const [locateMessage, setLocateMessage] = useState<string | null>(null);

  // Settings popover state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftKey, setDraftKey] = useState(windyApiKey);
  const [savedNotice, setSavedNotice] = useState(false);
  const settingsContainerRef = useRef<HTMLDivElement | null>(null);

  // Debounced search effect (async only — avoids synchronous setState inside effect)
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;

    const reqId = ++searchRequestIdRef.current;

    const timer = window.setTimeout(() => {
      setIsSearching(true);
      void onSearchLocations(trimmed, locale)
        .then((items) => {
          if (searchRequestIdRef.current !== reqId) return;
          setResults(items);
          setHighlightedIdx(items.length > 0 ? 0 : -1);
          setIsSearching(false);
        })
        .catch(() => {
          if (searchRequestIdRef.current !== reqId) return;
          const parsed = parseCoordinateQuery(trimmed);
          setResults(parsed ? [parsed] : []);
          setHighlightedIdx(parsed ? 0 : -1);
          setIsSearching(false);
        });
    }, 280);

    return () => window.clearTimeout(timer);
  }, [query, locale, onSearchLocations]);

  // Outside-click & Escape handling for search dropdown and settings popover
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        dropdownOpen &&
        searchContainerRef.current &&
        target &&
        !searchContainerRef.current.contains(target)
      ) {
        setDropdownOpen(false);
      }
      if (
        settingsOpen &&
        settingsContainerRef.current &&
        target &&
        !settingsContainerRef.current.contains(target)
      ) {
        setSettingsOpen(false);
      }
    };

    const handleGlobalKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dropdownOpen) setDropdownOpen(false);
        if (settingsOpen) setSettingsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleGlobalKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleGlobalKey);
    };
  }, [dropdownOpen, settingsOpen]);

  // Auto-clear geolocation feedback toast
  useEffect(() => {
    if (!locateMessage) return;
    const timer = window.setTimeout(() => setLocateMessage(null), 3600);
    return () => window.clearTimeout(timer);
  }, [locateMessage]);

  const handleChooseResult = (loc: LocationPoint) => {
    onSelectLocation(loc);
    setQuery('');
    setResults([]);
    setDropdownOpen(false);
    setHighlightedIdx(-1);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!dropdownOpen) setDropdownOpen(true);
      if (results.length > 0) {
        setHighlightedIdx((prev) => (prev + 1) % results.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length > 0) {
        setHighlightedIdx((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (highlightedIdx >= 0 && results[highlightedIdx]) {
        handleChooseResult(results[highlightedIdx]);
      } else {
        const directCoords = parseCoordinateQuery(query);
        if (directCoords) {
          handleChooseResult(directCoords);
        } else if (results[0]) {
          handleChooseResult(results[0]);
        }
      }
    } else if (event.key === 'Escape') {
      setDropdownOpen(false);
    }
  };

  const handleLocateMe = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocateMessage(t.header.locateUnavailable);
      return;
    }

    setLocating(true);
    setLocateMessage(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lat = Number(pos.coords.latitude.toFixed(4));
        const lon = Number(pos.coords.longitude.toFixed(4));
        onSelectLocation({
          name: 'Current Location',
          nameZh: '当前位置',
          lat,
          lon,
          elevationM:
            typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
              ? Math.round(pos.coords.altitude)
              : undefined,
        });
      },
      (err) => {
        setLocating(false);
        setLocateMessage(
          err.code === err.PERMISSION_DENIED ? t.header.locateDenied : t.header.locateUnavailable,
        );
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  };

  const handleToggleSettings = () => {
    setSettingsOpen((prev) => {
      const next = !prev;
      if (next) {
        setDraftKey(windyApiKey);
        setSavedNotice(false);
      }
      return next;
    });
  };

  const handleSaveWindyKey = () => {
    onUpdateWindyKey(draftKey.trim());
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleResetWindyKey = () => {
    setDraftKey('');
    onUpdateWindyKey('');
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const currentLocName = formatLocationDisplayName(location, locale);
  const showDropdown = dropdownOpen && query.trim().length > 0;
  const activeDescendantId =
    showDropdown && highlightedIdx >= 0 ? `search-result-option-${highlightedIdx}` : undefined;

  return (
    <header className="obs-header">
      <div className="app-container">
        <div className="obs-header-primary">
          {/* Editorial Brand Lockup */}
          <div className="obs-brand">
            <div className="obs-brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M3 16.8C6.6 14.9 10.2 14.3 12 14.3C13.8 14.3 17.4 14.9 21 16.8"
                  stroke="hsl(36, 26%, 82%)"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <path
                  d="M6.4 14.9A5.8 5.8 0 0 1 17.6 14.9"
                  stroke="hsl(35, 92%, 62%)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path
                  d="M8.8 14.4A3.4 3.4 0 0 1 15.2 14.4"
                  fill="hsl(14, 84%, 58%)"
                  fillOpacity="0.82"
                />
                <path
                  d="M12 4.5V7.1M6.2 7.2L7.8 8.8M17.8 7.2L16.2 8.8"
                  stroke="hsl(35, 92%, 62%)"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeOpacity="0.85"
                />
              </svg>
            </div>

            <div className="obs-brand-text">
              <div className="obs-brand-row">
                <h1 className="obs-brand-title">{t.brand.title}</h1>
                <span className="obs-brand-subtitle">{t.brand.subtitle}</span>
              </div>
              <div className="obs-brand-coords" title={`${currentLocName} · ${formatCoords(location.lat, location.lon)}`}>
                <span className="obs-brand-loc-name">{currentLocName}</span>
                <span>·</span>
                <span>{formatCoords(location.lat, location.lon)}</span>
                {typeof location.elevationM === 'number' && Number.isFinite(location.elevationM) ? (
                  <>
                    <span>·</span>
                    <span>
                      {Math.round(location.elevationM)}
                      {t.header.elevationUnit}
                    </span>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          {/* Global City & Lat/Lon Search + Locate Me */}
          <div className="obs-search-zone" ref={searchContainerRef}>
            <div className="obs-search-box">
              <span className="obs-search-icon" aria-hidden="true">
                {isSearching ? (
                  <Loader2 size={15} className="obs-spin" />
                ) : (
                  <Search size={15} />
                )}
              </span>

              <input
                id="location-search-input"
                type="text"
                className="obs-search-input"
                value={query}
                onChange={(e) => {
                  const next = e.target.value;
                  setQuery(next);
                  if (!next.trim()) {
                    searchRequestIdRef.current += 1;
                    setResults([]);
                    setIsSearching(false);
                    setHighlightedIdx(-1);
                    setDropdownOpen(false);
                  } else {
                    setDropdownOpen(true);
                  }
                }}
                onFocus={() => {
                  if (query.trim().length > 0) setDropdownOpen(true);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder={t.header.searchPlaceholder}
                aria-label={t.header.searchAriaLabel}
                role="combobox"
                aria-expanded={showDropdown}
                aria-controls="location-search-listbox"
                aria-activedescendant={activeDescendantId}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
              />

              {query ? (
                <button
                  id="location-search-clear-btn"
                  type="button"
                  className="obs-search-clear"
                  onClick={() => {
                    searchRequestIdRef.current += 1;
                    setQuery('');
                    setResults([]);
                    setIsSearching(false);
                    setHighlightedIdx(-1);
                    setDropdownOpen(false);
                  }}
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              ) : null}

              {showDropdown ? (
                <div
                  id="location-search-listbox"
                  className="obs-search-dropdown"
                  role="listbox"
                  aria-label={t.header.searchAriaLabel}
                >
                  {isSearching ? (
                    <div className="obs-search-status">
                      <Loader2 size={14} className="obs-spin" />
                      <span>{t.header.searching}</span>
                    </div>
                  ) : results.length > 0 ? (
                    results.map((item, idx) => {
                      const display = formatLocationDisplayName(item, locale);
                      const secondaryParts = [item.admin, item.country].filter(Boolean);
                      const isHighlighted = idx === highlightedIdx;
                      return (
                        <button
                          key={`${item.lat}-${item.lon}-${idx}`}
                          id={`search-result-option-${idx}`}
                          type="button"
                          role="option"
                          aria-selected={isHighlighted}
                          className={`obs-search-option${
                            isHighlighted ? ' obs-search-option--highlighted' : ''
                          }`}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          onClick={() => handleChooseResult(item)}
                        >
                          <span className="obs-search-option-main">
                            <span className="obs-search-option-name">{display}</span>
                            {secondaryParts.length > 0 ? (
                              <span className="obs-search-option-sub">
                                {secondaryParts.join(', ')}
                              </span>
                            ) : null}
                          </span>
                          <span className="obs-search-option-coords">
                            {formatCoords(item.lat, item.lon)}
                          </span>
                        </button>
                      );
                    })
                  ) : (
                    <div className="obs-search-status">{t.header.searchNoResults}</div>
                  )}
                </div>
              ) : null}
            </div>

            <button
              id="locate-me-btn"
              type="button"
              className="obs-locate-btn"
              onClick={handleLocateMe}
              disabled={locating}
              title={t.header.locateMe}
              aria-label={t.header.locateMe}
            >
              {locating ? (
                <Loader2 size={14} className="obs-spin" />
              ) : (
                <MapPin size={14} />
              )}
              <span className="obs-locate-label">
                {locating ? t.header.locating : t.header.locateMe}
              </span>
            </button>

            {locateMessage ? (
              <div className="obs-locate-feedback" role="status">
                {locateMessage}
              </div>
            ) : null}
          </div>

          {/* Right Controls: NWP Model Switcher, Locale, Settings, Methodology */}
          <div className="obs-controls">
            <div
              className="obs-segmented"
              role="group"
              aria-label={t.header.modelLabel}
            >
              <button
                id="model-toggle-gfs"
                type="button"
                className={`obs-segmented-btn${
                  activeModel === 'gfs' ? ' obs-segmented-btn--active' : ''
                }`}
                aria-pressed={activeModel === 'gfs'}
                disabled={loading && activeModel === 'gfs'}
                onClick={() => onChangeModel('gfs')}
              >
                {t.header.gfsLabel}
              </button>
              <button
                id="model-toggle-ecmwf"
                type="button"
                className={`obs-segmented-btn${
                  activeModel === 'ecmwf' ? ' obs-segmented-btn--active' : ''
                }`}
                aria-pressed={activeModel === 'ecmwf'}
                disabled={loading && activeModel === 'ecmwf'}
                onClick={() => onChangeModel('ecmwf')}
              >
                {t.header.ecmwfLabel}
              </button>
            </div>

            <button
              id="lang-toggle-btn"
              type="button"
              className="obs-toolbar-btn obs-toolbar-btn--lang"
              onClick={() => onChangeLocale(locale === 'en' ? 'zh' : 'en')}
              title={t.header.langToggleTitle}
              aria-label={t.header.langToggleTitle}
            >
              {locale === 'en' ? '中文' : 'EN'}
            </button>

            <div className="obs-settings-anchor" ref={settingsContainerRef}>
              <button
                id="settings-btn"
                type="button"
                className={`obs-toolbar-btn obs-toolbar-btn--icon${
                  settingsOpen ? ' obs-toolbar-btn--active' : ''
                }`}
                onClick={handleToggleSettings}
                aria-expanded={settingsOpen}
                aria-controls="settings-popover"
                aria-label={t.header.settingsLabel}
                title={t.header.settingsLabel}
              >
                <Settings size={15} />
              </button>

              {settingsOpen ? (
                <div
                  id="settings-popover"
                  className="settings-popover"
                  role="dialog"
                  aria-label={t.settings.title}
                >
                  <div className="settings-popover-header">
                    <span className="settings-popover-title">{t.settings.title}</span>
                    <button
                      id="settings-close-btn"
                      type="button"
                      className="obs-search-clear"
                      style={{ position: 'static', transform: 'none' }}
                      onClick={() => setSettingsOpen(false)}
                      aria-label={t.settings.closeLabel}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div>
                    <label htmlFor="windy-key-input" className="settings-field-label">
                      {t.settings.windyKeyLabel}
                    </label>
                    <input
                      id="windy-key-input"
                      type="text"
                      className="settings-input"
                      value={draftKey}
                      onChange={(e) => setDraftKey(e.target.value)}
                      placeholder={t.settings.windyKeyPlaceholder}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </div>

                  <p className="settings-hint">{t.settings.windyKeyHint}</p>

                  <div className="settings-status-row">
                    <span>
                      <span className="settings-status-dot" aria-hidden="true" />
                      {windyApiKey.trim()
                        ? t.settings.windyKeyActive
                        : t.settings.windyKeyFallback}
                    </span>
                    <a
                      href="https://api.windy.com/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <span>{t.settings.getKeyLink}</span>
                      <ExternalLink size={11} />
                    </a>
                  </div>

                  <div className="settings-actions">
                    <button
                      id="windy-key-save-btn"
                      type="button"
                      className="obs-btn obs-btn--primary"
                      onClick={handleSaveWindyKey}
                      style={{ flex: 1 }}
                    >
                      {savedNotice ? <Check size={14} /> : null}
                      <span>
                        {savedNotice ? t.settings.savedFeedback : t.settings.saveBtn}
                      </span>
                    </button>
                    <button
                      id="windy-key-reset-btn"
                      type="button"
                      className="obs-btn obs-btn--ghost"
                      onClick={handleResetWindyKey}
                      title={t.settings.resetBtn}
                    >
                      <RotateCcw size={13} />
                      <span>{t.settings.resetBtn}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <button
              id="methodology-btn"
              type="button"
              className="obs-toolbar-btn"
              onClick={onOpenMethodology}
              aria-label={t.header.methodologyLabel}
              title={t.header.methodologyLabel}
            >
              <BookOpen size={15} />
              <span className="obs-guide-label">{t.header.methodologyLabel}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quick-Preset Photography Locations Strip */}
      {presets.length > 0 ? (
        <nav className="obs-presets-wrap" aria-label={t.header.presetsLabel}>
          <div className="app-container">
            <div className="obs-presets-bar">
              <span className="obs-presets-label">{t.header.presetsLabel}</span>
              {presets.map((preset, idx) => {
                const active = isSamePreset(preset, location);
                return (
                  <button
                    key={`${preset.name}-${idx}`}
                    id={`preset-btn-${idx}`}
                    type="button"
                    className={`obs-preset-btn${active ? ' obs-preset-btn--active' : ''}`}
                    aria-pressed={active}
                    onClick={() => onSelectLocation(preset)}
                  >
                    {formatLocationDisplayName(preset, locale)}
                  </button>
                );
              })}
            </div>
          </div>
        </nav>
      ) : null}
    </header>
  );
}
