import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  AlertTriangle,
  Clock,
  Cloud,
  Compass,
  Crosshair,
  Layers,
  MapPin,
  Maximize2,
  Target,
} from 'lucide-react';
import { EARTH_RADIUS_KM } from '../engine/types.ts';
import type {
  AtmosphericColumn,
  EventForecast,
  GlowTimelinePoint,
  Locale,
  LocationPoint,
  WindyPickerTelemetry,
} from '../engine/types.ts';
import { DEFAULT_WINDY_API_KEY } from '../services/presets.ts';
import './WindyMap.css';

export interface WindyMapProps {
  location: LocationPoint;
  event: EventForecast | null;
  locale: Locale;
  windyApiKey?: string;
  selectedTwilightMin?: number;
  onSelectLocation: (lat: number, lon: number) => void;
  onPickerUpdate?: (telemetry: WindyPickerTelemetry | null) => void;
  className?: string;
}

type ViewMode = 'clouds_embed' | 'raypath_js';
type EmbedOverlayId =
  | 'clouds'
  | 'hclouds'
  | 'mclouds'
  | 'lclouds'
  | 'satellite'
  | 'rain';
type EmbedProductId = 'ecmwf' | 'gfs';
type MapMode = 'idle' | 'loading' | 'windy' | 'fallback_leaflet' | 'fallback_svg';

interface OverlayMeta {
  id: string;
  labelEn: string;
  labelZh: string;
}

interface EmbedOverlayMeta {
  id: EmbedOverlayId;
  labelEn: string;
  labelZh: string;
}

interface EmbedModelMeta {
  id: EmbedProductId;
  label: string;
}

const EMBED_OVERLAYS: readonly EmbedOverlayMeta[] = [
  { id: 'clouds', labelEn: 'Clouds', labelZh: '总云量' },
  { id: 'hclouds', labelEn: 'High', labelZh: '高云' },
  { id: 'mclouds', labelEn: 'Mid', labelZh: '中云' },
  { id: 'lclouds', labelEn: 'Low', labelZh: '低云' },
  { id: 'satellite', labelEn: 'Satellite', labelZh: '卫星云图' },
  { id: 'rain', labelEn: 'Rain', labelZh: '降水' },
];

const EMBED_MODELS: readonly EmbedModelMeta[] = [
  { id: 'ecmwf', label: 'ECMWF' },
  { id: 'gfs', label: 'GFS' },
];

const PRIORITY_OVERLAYS: readonly OverlayMeta[] = [
  { id: 'clouds', labelEn: 'Clouds', labelZh: '总云量' },
  { id: 'hclouds', labelEn: 'High', labelZh: '高云' },
  { id: 'mclouds', labelEn: 'Mid', labelZh: '中云' },
  { id: 'lclouds', labelEn: 'Low', labelZh: '低云' },
  { id: 'rain', labelEn: 'Rain', labelZh: '降水' },
  { id: 'wind', labelEn: 'Wind', labelZh: '风场' },
  { id: 'rh', labelEn: 'RH', labelZh: '湿度' },
  { id: 'temp', labelEn: 'Temp', labelZh: '气温' },
  { id: 'cbase', labelEn: 'Base', labelZh: '云底' },
  { id: 'pressure', labelEn: 'Press', labelZh: '气压' },
];

const PRIORITY_LEVELS: readonly OverlayMeta[] = [
  { id: 'surface', labelEn: 'Sfc', labelZh: '地面' },
  { id: '850h', labelEn: '850h', labelZh: '850h' },
  { id: '700h', labelEn: '700h', labelZh: '700h' },
  { id: '500h', labelEn: '500h', labelZh: '500h' },
  { id: '300h', labelEn: '300h', labelZh: '300h' },
];

const LEAFLET_JS_URL = 'https://unpkg.com/leaflet@1.4.0/dist/leaflet.js';
const LEAFLET_CSS_URL = 'https://unpkg.com/leaflet@1.4.0/dist/leaflet.css';
const WINDY_BOOT_URL = 'https://api.windy.com/assets/map-forecast/libBoot.js';
const WINDY_INIT_TIMEOUT_MS = 12_000;

/* Minimal strict Leaflet 1.4.0 & Windy API ambient typings (no `any`) */
interface LeafletLatLng {
  lat: number;
  lng: number;
}

interface LeafletClickEvent {
  latlng: LeafletLatLng;
  originalEvent?: Event;
}

interface LeafletLayer {
  addTo(target: LeafletMap | LeafletLayerGroup): LeafletLayer;
  bindPopup(html: string, options?: Record<string, unknown>): LeafletLayer;
  bindTooltip?(text: string, options?: Record<string, unknown>): LeafletLayer;
  on(event: string, handler: (e: LeafletClickEvent) => void): LeafletLayer;
  remove?(): void;
}

interface LeafletLayerGroup extends LeafletLayer {
  clearLayers(): LeafletLayerGroup;
  addLayer(layer: LeafletLayer): LeafletLayerGroup;
}

interface LeafletMap {
  setView(
    center: [number, number],
    zoom?: number,
    options?: Record<string, unknown>,
  ): LeafletMap;
  panTo(center: [number, number], options?: Record<string, unknown>): LeafletMap;
  fitBounds(
    bounds: [[number, number], [number, number]],
    options?: Record<string, unknown>,
  ): LeafletMap;
  getZoom(): number;
  getCenter(): LeafletLatLng;
  invalidateSize(animate?: boolean): LeafletMap;
  on(event: string, handler: (e: LeafletClickEvent) => void): LeafletMap;
  off(event: string, handler: (e: LeafletClickEvent) => void): LeafletMap;
  removeLayer(layer: LeafletLayer): LeafletMap;
  remove(): void;
}

interface LeafletStatic {
  map(el: HTMLElement, options?: Record<string, unknown>): LeafletMap;
  tileLayer(url: string, options?: Record<string, unknown>): LeafletLayer;
  layerGroup(): LeafletLayerGroup;
  polyline(
    latlngs: Array<[number, number]>,
    options?: Record<string, unknown>,
  ): LeafletLayer;
  polygon(
    latlngs: Array<[number, number]>,
    options?: Record<string, unknown>,
  ): LeafletLayer;
  circleMarker(
    latlng: [number, number],
    options?: Record<string, unknown>,
  ): LeafletLayer;
  marker(
    latlng: [number, number],
    options?: Record<string, unknown>,
  ): LeafletLayer;
  divIcon(options?: Record<string, unknown>): unknown;
  DomEvent?: {
    stopPropagation(e: unknown): void;
  };
}

interface WindyStore {
  get(key: string): unknown;
  set(key: string, value: unknown): boolean;
  getAllowed(key: string): unknown;
  on(key: string, cb: (value: unknown) => void): void;
  off(key: string, cb: (value: unknown) => void): void;
}

interface WindyPickerParams {
  lat: number;
  lon: number;
  values: unknown;
  overlay?: string;
}

interface WindyPicker {
  open(coords: { lat: number; lon: number }): void;
  close(): void;
  getParams(): WindyPickerParams | null;
  on(event: string, cb: (payload?: unknown) => void): void;
  off(event: string, cb: (payload?: unknown) => void): void;
}

interface WindyOverlayFormatter {
  metric?: string;
  convertValue?: (val: unknown) => string | number;
}

interface WindyAPI {
  map: LeafletMap;
  store: WindyStore;
  picker?: WindyPicker;
  overlays?: Record<string, WindyOverlayFormatter | undefined>;
}

interface WindyInitOptions {
  key: string;
  lat: number;
  lon: number;
  zoom: number;
  overlay: string;
  hourFormat: '24h' | '12h';
  verbose: boolean;
}

interface WindyWindow extends Window {
  L?: LeafletStatic;
  windyInit?: (
    options: WindyInitOptions,
    callback: (api: WindyAPI) => void,
  ) => void;
}

/* Module-level singletons to strictly guarantee one script load & one #windy instance per page */
let leafletJsPromise: Promise<LeafletStatic> | null = null;
let windyBootPromise: Promise<void> | null = null;

interface WindySingleton {
  hostEl: HTMLDivElement | null;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  api: WindyAPI | null;
  initPromise: Promise<WindyAPI> | null;
  errorMessage: string | null;
  lastKey: string | null;
}

const windySingleton: WindySingleton = {
  hostEl: null,
  status: 'idle',
  api: null,
  initPromise: null,
  errorMessage: null,
  lastKey: null,
};

function getWindyWindow(): WindyWindow {
  return window as unknown as WindyWindow;
}

function loadScriptOnce(src: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(id) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error(`Failed to load script: ${src}`)),
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.addEventListener(
      'load',
      () => {
        script.dataset.loaded = 'true';
        resolve();
      },
      { once: true },
    );
    script.addEventListener(
      'error',
      () => {
        script.remove();
        reject(new Error(`Failed to load script: ${src}`));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
}

function loadLeafletJs(): Promise<LeafletStatic> {
  const win = getWindyWindow();
  if (win.L) return Promise.resolve(win.L);
  if (!leafletJsPromise) {
    leafletJsPromise = loadScriptOnce(LEAFLET_JS_URL, 'rosysky-leaflet-js')
      .then(() => {
        const L = getWindyWindow().L;
        if (!L) throw new Error('Leaflet 1.4.0 loaded without window.L');
        return L;
      })
      .catch((err) => {
        leafletJsPromise = null;
        throw err;
      });
  }
  return leafletJsPromise;
}

function loadWindyBootScript(): Promise<void> {
  const win = getWindyWindow();
  if (typeof win.windyInit === 'function') return Promise.resolve();
  if (!windyBootPromise) {
    windyBootPromise = loadLeafletJs()
      .then(() => loadScriptOnce(WINDY_BOOT_URL, 'rosysky-windy-boot'))
      .then(() => {
        if (typeof getWindyWindow().windyInit !== 'function') {
          throw new Error('Windy libBoot.js loaded without window.windyInit');
        }
      })
      .catch((err) => {
        windyBootPromise = null;
        throw err;
      });
  }
  return windyBootPromise;
}

/**
 * Only injected when Windy fails and we render the standalone fallback Leaflet map.
 * Never injected alongside Windy (Leaflet CSS conflicts with Windy's fixed CSS).
 */
function ensureFallbackLeafletCss(): void {
  if (document.getElementById('rosysky-leaflet-fallback-css')) return;
  const link = document.createElement('link');
  link.id = 'rosysky-leaflet-fallback-css';
  link.rel = 'stylesheet';
  link.href = LEAFLET_CSS_URL;
  document.head.appendChild(link);
}

function ensureWindyHostAttached(slotEl: HTMLElement): HTMLDivElement {
  if (!windySingleton.hostEl) {
    const el = document.createElement('div');
    el.id = 'windy';
    el.className = 'windy-native-host';
    windySingleton.hostEl = el;
  }
  if (windySingleton.hostEl.parentElement !== slotEl) {
    slotEl.appendChild(windySingleton.hostEl);
  }
  return windySingleton.hostEl;
}

function initWindySingleton(
  slotEl: HTMLElement,
  lat: number,
  lon: number,
  apiKey: string,
): Promise<WindyAPI> {
  ensureWindyHostAttached(slotEl);

  if (windySingleton.status === 'ready' && windySingleton.api) {
    const api = windySingleton.api;
    globalThis.requestAnimationFrame(() => {
      try {
        api.map.invalidateSize(false);
      } catch {
        // Ignore invalidate errors during transitions.
      }
    });
    return Promise.resolve(api);
  }

  if (windySingleton.status === 'loading' && windySingleton.initPromise) {
    return windySingleton.initPromise;
  }

  if (windySingleton.status === 'failed') {
    if (windySingleton.lastKey === apiKey) {
      return Promise.reject(
        new Error(windySingleton.errorMessage ?? 'Windy map failed to initialize'),
      );
    }
    // User supplied a new API key after a previous failure: reset host and retry cleanly.
    if (windySingleton.hostEl) {
      windySingleton.hostEl.remove();
      windySingleton.hostEl = null;
    }
    windySingleton.status = 'idle';
    windySingleton.errorMessage = null;
    ensureWindyHostAttached(slotEl);
  }

  windySingleton.status = 'loading';
  windySingleton.errorMessage = null;
  windySingleton.lastKey = apiKey;

  const initPromise = new Promise<WindyAPI>((resolve, reject) => {
    let settled = false;

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      windySingleton.status = 'failed';
      windySingleton.errorMessage = message;
      windySingleton.initPromise = null;
      reject(new Error(message));
    };

    const timeoutId = globalThis.setTimeout(() => {
      fail('Windy Map API initialization timed out after 12s');
    }, WINDY_INIT_TIMEOUT_MS);

    loadWindyBootScript()
      .then(() => {
        if (settled) return;
        const win = getWindyWindow();
        if (typeof win.windyInit !== 'function') {
          globalThis.clearTimeout(timeoutId);
          fail('window.windyInit unavailable');
          return;
        }

        ensureWindyHostAttached(slotEl);
        try {
          win.windyInit(
            {
              key: apiKey,
              lat,
              lon,
              zoom: 6,
              overlay: 'wind',
              hourFormat: '24h',
              verbose: false,
            },
            (api: WindyAPI) => {
              if (settled) return;
              settled = true;
              globalThis.clearTimeout(timeoutId);
              windySingleton.status = 'ready';
              windySingleton.api = api;
              resolve(api);
            },
          );
        } catch (err) {
          globalThis.clearTimeout(timeoutId);
          fail(
            err instanceof Error
              ? err.message
              : 'Windy initialization threw an exception',
          );
        }
      })
      .catch((err) => {
        globalThis.clearTimeout(timeoutId);
        fail(err instanceof Error ? err.message : 'Failed to load Windy scripts');
      });
  });

  windySingleton.initPromise = initPromise;
  return initPromise;
}

/* Geodesic & coordinate helpers */
function normalizeLon(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function clampLat(lat: number): number {
  return Math.max(-85, Math.min(85, lat));
}

function unwrapLonNear(lon: number, refLon: number): number {
  let out = lon;
  while (out - refLon > 180) out -= 360;
  while (out - refLon < -180) out += 360;
  return out;
}

function destinationPoint(
  latDeg: number,
  lonDeg: number,
  bearingDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const phi1 = latDeg * rad;
  const lam1 = lonDeg * rad;
  const theta = bearingDeg * rad;
  const delta = distanceKm / EARTH_RADIUS_KM;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinDelta = Math.sin(delta);
  const cosDelta = Math.cos(delta);

  const sinPhi2 = sinPhi1 * cosDelta + cosPhi1 * sinDelta * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(theta) * sinDelta * cosPhi1;
  const x = cosDelta - sinPhi1 * sinPhi2;
  const lam2 = lam1 + Math.atan2(y, x);

  return {
    lat: phi2 * deg,
    lon: normalizeLon(lam2 * deg),
  };
}

function approxDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (unwrapLonNear(lon2, lon1) - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function getActiveTimelinePoint(
  event: EventForecast | null,
  selectedTwilightMin?: number,
): GlowTimelinePoint | null {
  if (!event || event.timeline.length === 0) return null;
  if (typeof selectedTwilightMin !== 'number' || !Number.isFinite(selectedTwilightMin)) {
    return event.peakPoint;
  }
  let best = event.timeline[0];
  let bestDiff = Math.abs(best.twilightMin - selectedTwilightMin);
  for (const pt of event.timeline) {
    const diff = Math.abs(pt.twilightMin - selectedTwilightMin);
    if (diff < bestDiff) {
      best = pt;
      bestDiff = diff;
    }
  }
  return best;
}

function interpolateRayPointAtKm(
  columns: readonly AtmosphericColumn[],
  targetKm: number,
  refLon: number,
): [number, number] | null {
  if (columns.length === 0) return null;
  if (targetKm <= columns[0].distanceKm) {
    return [columns[0].lat, unwrapLonNear(columns[0].lon, refLon)];
  }
  const last = columns[columns.length - 1];
  if (targetKm >= last.distanceKm) {
    return [last.lat, unwrapLonNear(last.lon, refLon)];
  }
  for (let i = 0; i < columns.length - 1; i++) {
    const c0 = columns[i];
    const c1 = columns[i + 1];
    if (targetKm >= c0.distanceKm && targetKm <= c1.distanceKm) {
      const span = c1.distanceKm - c0.distanceKm;
      const t = span > 0 ? (targetKm - c0.distanceKm) / span : 0;
      const lon0 = unwrapLonNear(c0.lon, refLon);
      const lon1 = unwrapLonNear(c1.lon, refLon);
      return [c0.lat + (c1.lat - c0.lat) * t, lon0 + (lon1 - lon0) * t];
    }
  }
  return null;
}

function extractIlluminatedSubpath(
  columns: readonly AtmosphericColumn[],
  minKm: number,
  maxKm: number,
  refLon: number,
): Array<[number, number]> {
  if (columns.length < 2 || maxKm <= minKm) return [];
  const lo = Math.max(columns[0].distanceKm, minKm);
  const hi = Math.min(columns[columns.length - 1].distanceKm, maxKm);
  if (hi <= lo) return [];

  const points: Array<[number, number]> = [];
  const startPt = interpolateRayPointAtKm(columns, lo, refLon);
  if (startPt) points.push(startPt);

  for (const col of columns) {
    if (col.distanceKm > lo + 1 && col.distanceKm < hi - 1) {
      points.push([col.lat, unwrapLonNear(col.lon, refLon)]);
    }
  }

  const endPt = interpolateRayPointAtKm(columns, hi, refLon);
  if (endPt) points.push(endPt);
  return points;
}

function classifyColumnColor(col: AtmosphericColumn): {
  fill: string;
  stroke: string;
  statusEn: string;
  statusZh: string;
} {
  if (col.cloudTotal > 75 || col.cloudLow > 60) {
    return {
      fill: '#e25263',
      stroke: '#2d0c12',
      statusEn: 'Dense / Blocking',
      statusZh: '厚云 / 潜在遮挡',
    };
  }
  if (col.cloudTotal >= 20) {
    return {
      fill: '#f5a63a',
      stroke: '#2b1b06',
      statusEn: 'Optimal Canvas',
      statusZh: '理想霞幕云层',
    };
  }
  return {
    fill: '#3ec99a',
    stroke: '#08261c',
    statusEn: 'Clear Window',
    statusZh: '通透晴空窗',
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatPickerValue(
  api: WindyAPI,
  overlay: string,
  rawValues: unknown,
): string {
  const formatter = api.overlays?.[overlay];
  if (formatter?.convertValue) {
    try {
      const converted = formatter.convertValue(
        Array.isArray(rawValues) ? rawValues[0] : rawValues,
      );
      if (converted !== undefined && converted !== null && String(converted).length > 0) {
        const text = String(converted).trim();
        const metric = formatter.metric?.trim() ?? '';
        if (metric && !text.includes(metric)) {
          return `${text} ${metric}`;
        }
        return text;
      }
    } catch {
      // Fall through to generic formatting.
    }
  }

  if (overlay === 'wind' && Array.isArray(rawValues) && rawValues.length >= 2) {
    const u = Number(rawValues[0]);
    const v = Number(rawValues[1]);
    if (Number.isFinite(u) && Number.isFinite(v)) {
      const speed = Math.hypot(u, v);
      const dir = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
      return `${speed.toFixed(1)} m/s · ${Math.round(dir)}°`;
    }
  }

  const numeric = Array.isArray(rawValues)
    ? Number(rawValues[0])
    : Number(rawValues);

  if (!Number.isFinite(numeric)) return '—';

  switch (overlay) {
    case 'clouds':
    case 'hclouds':
    case 'mclouds':
    case 'lclouds':
    case 'rh':
      return `${Math.round(numeric)}%`;
    case 'temp': {
      const c = numeric > 150 ? numeric - 273.15 : numeric;
      return `${c.toFixed(1)}°C`;
    }
    case 'rain':
      return `${numeric.toFixed(1)} mm`;
    case 'pressure': {
      const hpa = numeric > 2000 ? numeric / 100 : numeric;
      return `${Math.round(hpa)} hPa`;
    }
    case 'cbase':
      return `${Math.round(numeric)} m`;
    default:
      return numeric.toFixed(1);
  }
}

function syncWindyTimestamp(api: WindyAPI, targetTimestampMs: number): void {
  if (!Number.isFinite(targetTimestampMs)) return;

  let clampedTs = targetTimestampMs;
  try {
    const allowed = api.store.getAllowed('timestamp');
    if (Array.isArray(allowed) && allowed.length === 2) {
      const minTs = Number(allowed[0]);
      const maxTs = Number(allowed[1]);
      if (Number.isFinite(minTs) && Number.isFinite(maxTs) && maxTs > minTs) {
        clampedTs = Math.max(minTs, Math.min(maxTs, targetTimestampMs));
      }
    } else if (Array.isArray(allowed) && allowed.length > 2) {
      const nums = allowed
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v));
      if (nums.length > 0) {
        let best = nums[0];
        let bestDiff = Math.abs(best - targetTimestampMs);
        for (const ts of nums) {
          const diff = Math.abs(ts - targetTimestampMs);
          if (diff < bestDiff) {
            best = ts;
            bestDiff = diff;
          }
        }
        clampedTs = best;
      }
    } else {
      const now = Date.now();
      clampedTs = Math.max(
        now - 6 * 3600_000,
        Math.min(now + 9 * 86_400_000, targetTimestampMs),
      );
    }

    api.store.set('timestamp', clampedTs);
  } catch {
    // Ignore out-of-range Windy timestamp errors cleanly.
  }
}

function renderVectorOverlays(
  L: LeafletStatic,
  layerGroup: LeafletLayerGroup,
  location: LocationPoint,
  event: EventForecast | null,
  selectedTwilightMin: number | undefined,
  locale: Locale,
): void {
  layerGroup.clearLayers();
  const refLon = location.lon;
  const activePoint = getActiveTimelinePoint(event, selectedTwilightMin);
  const peakColor = activePoint?.hex || event?.peakColorHex || '#f5a63a';

  if (event && event.columns.length > 0) {
    const { azimuthDeg, compassDir } = event.geometry;
    const cols = event.columns;

    // 1. Subtle +/-12 deg horizontal field-of-view compass wedge toward rising/setting sun
    const wedgeRangeKm = 260;
    const wedgeCoords: Array<[number, number]> = [[location.lat, refLon]];
    for (let offset = -12; offset <= 12; offset += 3) {
      const pt = destinationPoint(
        location.lat,
        location.lon,
        azimuthDeg + offset,
        wedgeRangeKm,
      );
      wedgeCoords.push([pt.lat, unwrapLonNear(pt.lon, refLon)]);
    }
    wedgeCoords.push([location.lat, refLon]);

    L.polygon(wedgeCoords, {
      color: '#f5a63a',
      weight: 1,
      opacity: 0.38,
      dashArray: '3 5',
      fillColor: peakColor,
      fillOpacity: 0.08,
      interactive: false,
    }).addTo(layerGroup);

    // 2. Geodesic 650 km Solar Azimuth Ray Path (-100..0 dashed trailing, 0..650 luminous solid)
    const trailingPoints: Array<[number, number]> = cols
      .filter((c) => c.distanceKm <= 0)
      .map((c) => [c.lat, unwrapLonNear(c.lon, refLon)]);

    if (trailingPoints.length >= 2) {
      L.polyline(trailingPoints, {
        color: '#a8b7cc',
        weight: 2,
        opacity: 0.65,
        dashArray: '5 6',
        interactive: false,
      }).addTo(layerGroup);
    }

    const sunwardPoints: Array<[number, number]> = cols
      .filter((c) => c.distanceKm >= 0)
      .map((c) => [c.lat, unwrapLonNear(c.lon, refLon)]);

    if (sunwardPoints.length >= 2) {
      // Soft atmospheric under-stroke
      L.polyline(sunwardPoints, {
        color: peakColor,
        weight: 6.5,
        opacity: 0.22,
        lineCap: 'round',
        interactive: false,
      }).addTo(layerGroup);

      // Primary crisp solar ray
      L.polyline(sunwardPoints, {
        color: '#f7b955',
        weight: 2.3,
        opacity: 0.92,
        lineCap: 'round',
        interactive: false,
      }).addTo(layerGroup);
    }

    // 3. Illuminated Sunset Glow Zone span along active twilight moment
    if (
      activePoint &&
      activePoint.illuminatedMinKm !== null &&
      activePoint.illuminatedMaxKm !== null
    ) {
      const glowSpan = extractIlluminatedSubpath(
        cols,
        activePoint.illuminatedMinKm,
        activePoint.illuminatedMaxKm,
        refLon,
      );
      if (glowSpan.length >= 2) {
        L.polyline(glowSpan, {
          color: activePoint.hex || peakColor,
          weight: 11,
          opacity: 0.36,
          lineCap: 'round',
          interactive: false,
        }).addTo(layerGroup);

        L.polyline(glowSpan, {
          color: activePoint.hex || '#ff6d4a',
          weight: 4,
          opacity: 0.96,
          lineCap: 'round',
          interactive: false,
        }).addTo(layerGroup);
      }
    }

    // 4. Directional end-cap pill at far +650 km ray terminus
    const farCol = cols[cols.length - 1];
    if (farCol) {
      const capIcon = L.divIcon({
        className: 'wm-sun-cap-icon',
        html: `<div class="wm-sun-cap-pill">☀ ${Math.round(azimuthDeg)}° ${escapeHtml(compassDir)}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker([farCol.lat, unwrapLonNear(farCol.lon, refLon)], {
        icon: capIcon,
        interactive: false,
      }).addTo(layerGroup);
    }

    // 5. 16 Ray-Path Sampling Nodes with cloud opacity coloring & detailed popup
    const illumMin = activePoint?.illuminatedMinKm ?? null;
    const illumMax = activePoint?.illuminatedMaxKm ?? null;

    for (const col of cols) {
      if (col.distanceKm === 0) continue; // Rendered by dedicated Observatory observer pin

      const visual = classifyColumnColor(col);
      const isIlluminated =
        illumMin !== null &&
        illumMax !== null &&
        col.distanceKm >= illumMin &&
        col.distanceKm <= illumMax;

      const distLabel =
        col.distanceKm > 0 ? `+${col.distanceKm} km` : `${col.distanceKm} km`;
      const popupTitle =
        locale === 'zh'
          ? `射线采样点 ${distLabel}`
          : `Ray Sample ${distLabel}`;

      const popupHtml = `
        <div class="wm-popup-title">
          <span>${escapeHtml(popupTitle)}</span>
          <span style="color:${visual.fill}">${escapeHtml(locale === 'zh' ? visual.statusZh : visual.statusEn)}</span>
        </div>
        <div class="wm-popup-grid">
          <span class="wm-popup-k">${locale === 'zh' ? '总云量' : 'Total Cloud'}</span>
          <span class="wm-popup-v">${Math.round(col.cloudTotal)}%</span>
          <span class="wm-popup-k">${locale === 'zh' ? '高 / 中 / 低云' : 'H / M / L Cloud'}</span>
          <span class="wm-popup-v">${Math.round(col.cloudHigh)} / ${Math.round(col.cloudMid)} / ${Math.round(col.cloudLow)}%</span>
          <span class="wm-popup-k">${locale === 'zh' ? '气溶胶 AOD (550nm)' : 'CAMS AOD 550nm'}</span>
          <span class="wm-popup-v">${col.aod550.toFixed(2)}</span>
          <span class="wm-popup-k">${locale === 'zh' ? '近地面湿度' : 'Surface RH'}</span>
          <span class="wm-popup-v">${Math.round(col.rh2m)}%</span>
          <span class="wm-popup-k">${locale === 'zh' ? '坐标' : 'Coords'}</span>
          <span class="wm-popup-v">${col.lat.toFixed(2)}°, ${col.lon.toFixed(2)}°</span>
        </div>
      `;

      const marker = L.circleMarker([col.lat, unwrapLonNear(col.lon, refLon)], {
        radius: isIlluminated ? 6 : 4.6,
        color: isIlluminated ? '#fff4e0' : visual.stroke,
        weight: isIlluminated ? 2 : 1.5,
        fillColor: visual.fill,
        fillOpacity: 0.94,
      });

      marker.bindPopup(popupHtml, { closeButton: false, maxWidth: 250 });
      marker.on('click', (e) => {
        if (L.DomEvent && e.originalEvent) {
          L.DomEvent.stopPropagation(e.originalEvent);
        }
      });
      marker.addTo(layerGroup);
    }
  }

  // 6. Observer Location Observatory Reticle Pin (warm alabaster & amber crosshair)
  const observerSvg = `
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="16" cy="16" r="13" fill="rgba(16, 20, 28, 0.72)" stroke="#f4ece0" stroke-width="1.5"/>
      <circle cx="16" cy="16" r="7.5" stroke="#f5a63a" stroke-width="1.4" stroke-dasharray="2.5 2"/>
      <line x1="16" y1="1.5" x2="16" y2="6.5" stroke="#f4ece0" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="16" y1="25.5" x2="16" y2="30.5" stroke="#f4ece0" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="1.5" y1="16" x2="6.5" y2="16" stroke="#f4ece0" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="25.5" y1="16" x2="30.5" y2="16" stroke="#f4ece0" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="16" cy="16" r="3.4" fill="#f5a63a" stroke="#10141c" stroke-width="1"/>
    </svg>
  `;

  const observerIcon = L.divIcon({
    className: 'wm-observer-icon',
    html: observerSvg,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });

  const displayName =
    locale === 'zh' && location.nameZh ? location.nameZh : location.name;
  const localCol = event?.columns.find((c) => c.distanceKm === 0);
  const observerPopup = `
    <div class="wm-popup-title">
      <span>${escapeHtml(displayName)}</span>
      <span>0 km</span>
    </div>
    <div class="wm-popup-grid">
      <span class="wm-popup-k">${locale === 'zh' ? '观测点坐标' : 'Observer'}</span>
      <span class="wm-popup-v">${location.lat.toFixed(3)}°, ${location.lon.toFixed(3)}°</span>
      ${
        event
          ? `
        <span class="wm-popup-k">${locale === 'zh' ? '太阳方位角' : 'Solar Bearing'}</span>
        <span class="wm-popup-v">${Math.round(event.geometry.azimuthDeg)}° ${escapeHtml(event.geometry.compassDir)}</span>
        <span class="wm-popup-k">${locale === 'zh' ? '地平线时刻' : 'Horizon Time'}</span>
        <span class="wm-popup-v">${escapeHtml(event.geometry.localTimeStr)}</span>
      `
          : ''
      }
      ${
        localCol
          ? `
        <span class="wm-popup-k">${locale === 'zh' ? '局地云量 H/M/L' : 'Local Cloud H/M/L'}</span>
        <span class="wm-popup-v">${Math.round(localCol.cloudHigh)} / ${Math.round(localCol.cloudMid)} / ${Math.round(localCol.cloudLow)}%</span>
        <span class="wm-popup-k">${locale === 'zh' ? '局地 AOD (550nm)' : 'Local AOD 550nm'}</span>
        <span class="wm-popup-v">${localCol.aod550.toFixed(2)}</span>
      `
          : ''
      }
    </div>
  `;

  const obsMarker = L.marker([location.lat, refLon], { icon: observerIcon });
  obsMarker.bindPopup(observerPopup, { closeButton: false, maxWidth: 260 });
  obsMarker.on('click', (e) => {
    if (L.DomEvent && e.originalEvent) {
      L.DomEvent.stopPropagation(e.originalEvent);
    }
  });
  obsMarker.addTo(layerGroup);
}

/* Offline SVG Geodesic Radar Fallback (only if both Windy AND Leaflet CDN are unreachable) */
function OfflineAzimuthRadar({
  location,
  event,
  selectedTwilightMin,
  locale,
  onSelectLocation,
}: {
  location: LocationPoint;
  event: EventForecast | null;
  selectedTwilightMin?: number;
  locale: Locale;
  onSelectLocation: (lat: number, lon: number) => void;
}) {
  const activePoint = getActiveTimelinePoint(event, selectedTwilightMin);
  const azimuthDeg = event?.geometry.azimuthDeg ?? 270;
  const cx = 360;
  const cy = 260;
  const maxRadiusPx = 210;
  const kmToPx = maxRadiusPx / 650;

  const projectKm = (distKm: number, bearingDeg: number): [number, number] => {
    const rad = ((bearingDeg - 90) * Math.PI) / 180;
    return [cx + Math.cos(rad) * distKm * kmToPx, cy + Math.sin(rad) * distKm * kmToPx];
  };

  const handleSvgClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * 720;
    const sy = ((e.clientY - rect.top) / rect.height) * 520;
    const dx = sx - cx;
    const dy = sy - cy;
    const distKm = Math.hypot(dx, dy) / kmToPx;
    if (distKm < 8) return;
    const bearingDeg = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
    const dest = destinationPoint(location.lat, location.lon, bearingDeg, distKm);
    onSelectLocation(Number(dest.lat.toFixed(4)), Number(dest.lon.toFixed(4)));
  };

  const wedgeLeft = projectKm(280, azimuthDeg - 12);
  const wedgeRight = projectKm(280, azimuthDeg + 12);
  const rayBack = projectKm(-100, azimuthDeg);
  const rayFar = projectKm(650, azimuthDeg);

  const illumStart =
    activePoint && activePoint.illuminatedMinKm !== null
      ? projectKm(activePoint.illuminatedMinKm, azimuthDeg)
      : null;
  const illumEnd =
    activePoint && activePoint.illuminatedMaxKm !== null
      ? projectKm(activePoint.illuminatedMaxKm, azimuthDeg)
      : null;

  return (
    <div className="wm-svg-radar-wrap">
      <svg
        className="wm-svg-radar"
        viewBox="0 0 720 520"
        preserveAspectRatio="xMidYMid meet"
        onClick={handleSvgClick}
        role="img"
        aria-label={
          locale === 'zh'
            ? '离线太阳方位角射线雷达图'
            : 'Offline solar azimuth ray radar'
        }
      >
        {[150, 300, 450, 650].map((rKm) => (
          <g key={rKm}>
            <circle
              cx={cx}
              cy={cy}
              r={rKm * kmToPx}
              fill="none"
              stroke="rgba(240, 232, 220, 0.1)"
              strokeDasharray="3 5"
            />
            <text
              x={cx + 5}
              y={cy - rKm * kmToPx + 12}
              fill="rgba(168, 180, 196, 0.55)"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {rKm} km
            </text>
          </g>
        ))}

        {/* Compass crosshairs */}
        <line
          x1={cx}
          y1={cy - maxRadiusPx - 14}
          x2={cx}
          y2={cy + maxRadiusPx + 14}
          stroke="rgba(240, 232, 220, 0.08)"
        />
        <line
          x1={cx - maxRadiusPx - 14}
          y1={cy}
          x2={cx + maxRadiusPx + 14}
          y2={cy}
          stroke="rgba(240, 232, 220, 0.08)"
        />
        <text
          x={cx}
          y={cy - maxRadiusPx - 18}
          textAnchor="middle"
          fill="rgba(240, 232, 220, 0.65)"
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
        >
          N
        </text>
        <text
          x={cx + maxRadiusPx + 22}
          y={cy + 4}
          textAnchor="middle"
          fill="rgba(240, 232, 220, 0.45)"
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
        >
          E
        </text>
        <text
          x={cx}
          y={cy + maxRadiusPx + 26}
          textAnchor="middle"
          fill="rgba(240, 232, 220, 0.45)"
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
        >
          S
        </text>
        <text
          x={cx - maxRadiusPx - 22}
          y={cy + 4}
          textAnchor="middle"
          fill="rgba(240, 232, 220, 0.45)"
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
        >
          W
        </text>

        {/* +/- 12 deg FOV sector */}
        <polygon
          points={`${cx},${cy} ${wedgeLeft[0]},${wedgeLeft[1]} ${wedgeRight[0]},${wedgeRight[1]}`}
          fill="rgba(245, 166, 58, 0.1)"
          stroke="rgba(245, 166, 58, 0.36)"
          strokeDasharray="3 4"
        />

        {/* Ray path */}
        <line
          x1={rayBack[0]}
          y1={rayBack[1]}
          x2={cx}
          y2={cy}
          stroke="rgba(168, 183, 204, 0.65)"
          strokeWidth="2"
          strokeDasharray="5 5"
        />
        <line
          x1={cx}
          y1={cy}
          x2={rayFar[0]}
          y2={rayFar[1]}
          stroke="#f7b955"
          strokeWidth="2.5"
        />

        {/* Illuminated glow segment */}
        {illumStart && illumEnd && (
          <line
            x1={illumStart[0]}
            y1={illumStart[1]}
            x2={illumEnd[0]}
            y2={illumEnd[1]}
            stroke={activePoint?.hex || '#ff6d4a'}
            strokeWidth="7"
            strokeLinecap="round"
            opacity="0.72"
          />
        )}

        {/* 16 sample dots */}
        {event?.columns.map((col) => {
          const [px, py] = projectKm(col.distanceKm, azimuthDeg);
          const vis = classifyColumnColor(col);
          return (
            <circle
              key={col.distanceKm}
              cx={px}
              cy={py}
              r={col.distanceKm === 0 ? 6 : 4.5}
              fill={col.distanceKm === 0 ? '#f5a63a' : vis.fill}
              stroke="#10141c"
              strokeWidth="1.5"
            >
              <title>
                {`${col.distanceKm >= 0 ? `+${col.distanceKm}` : col.distanceKm} km · Cloud ${Math.round(col.cloudTotal)}% (H${Math.round(col.cloudHigh)}/M${Math.round(col.cloudMid)}/L${Math.round(col.cloudLow)}) · AOD ${col.aod550.toFixed(2)}`}
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

function AzimuthCompassDial({ azimuthDeg }: { azimuthDeg: number }) {
  const rotation = Number.isFinite(azimuthDeg) ? azimuthDeg : 270;
  return (
    <svg
      className="wm-compass-svg"
      width="34"
      height="34"
      viewBox="0 0 34 34"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="17"
        cy="17"
        r="15"
        fill="rgba(12, 16, 24, 0.72)"
        stroke="rgba(245, 166, 58, 0.44)"
        strokeWidth="1.2"
      />
      <circle
        cx="17"
        cy="17"
        r="11.5"
        stroke="rgba(240, 232, 220, 0.14)"
        strokeWidth="0.9"
        strokeDasharray="2 2.5"
      />
      <line
        x1="17"
        y1="2.5"
        x2="17"
        y2="5.3"
        stroke="rgba(244, 236, 224, 0.75)"
        strokeWidth="1.2"
      />
      <line
        x1="31.5"
        y1="17"
        x2="28.8"
        y2="17"
        stroke="rgba(244, 236, 224, 0.35)"
        strokeWidth="1"
      />
      <line
        x1="17"
        y1="31.5"
        x2="17"
        y2="28.8"
        stroke="rgba(244, 236, 224, 0.35)"
        strokeWidth="1"
      />
      <line
        x1="2.5"
        y1="17"
        x2="5.2"
        y2="17"
        stroke="rgba(244, 236, 224, 0.35)"
        strokeWidth="1"
      />
      <g transform={`rotate(${rotation.toFixed(1)} 17 17)`}>
        <line
          x1="17"
          y1="24.5"
          x2="17"
          y2="8.5"
          stroke="#f7b955"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <polygon points="17,5.2 21.2,12.4 17,10.6 12.8,12.4" fill="#ff9838" />
        <circle
          cx="17"
          cy="17"
          r="2.2"
          fill="#f4ece0"
          stroke="#10141c"
          strokeWidth="0.9"
        />
      </g>
    </svg>
  );
}

export function WindyMap({
  location,
  event,
  locale,
  windyApiKey,
  selectedTwilightMin,
  onSelectLocation,
  onPickerUpdate,
  className,
}: WindyMapProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const windySlotRef = useRef<HTMLDivElement | null>(null);
  const fallbackSlotRef = useRef<HTMLDivElement | null>(null);

  const windyApiRef = useRef<WindyAPI | null>(null);
  const fallbackMapRef = useRef<LeafletMap | null>(null);
  const vectorLayerRef = useRef<LeafletLayerGroup | null>(null);
  const lastCoordsRef = useRef<{ lat: number; lon: number } | null>(null);
  const pendingRecenterRef = useRef<boolean>(false);

  const onSelectLocationRef = useRef(onSelectLocation);
  const onPickerUpdateRef = useRef(onPickerUpdate);

  const [viewMode, setViewMode] = useState<ViewMode>('clouds_embed');
  const [hasActivatedRaypath, setHasActivatedRaypath] = useState<boolean>(false);
  const [embedOverlay, setEmbedOverlay] = useState<EmbedOverlayId>('clouds');
  const [embedProduct, setEmbedProduct] = useState<EmbedProductId>('ecmwf');

  const [mode, setMode] = useState<MapMode>('idle');
  const [allowedOverlays, setAllowedOverlays] = useState<OverlayMeta[]>([]);
  const [activeOverlay, setActiveOverlay] = useState<string>('wind');
  const [allowedLevels, setAllowedLevels] = useState<OverlayMeta[]>([]);
  const [activeLevel, setActiveLevel] = useState<string>('surface');
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [pickerSummary, setPickerSummary] = useState<string | null>(null);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);

  useEffect(() => {
    onSelectLocationRef.current = onSelectLocation;
  }, [onSelectLocation]);

  useEffect(() => {
    onPickerUpdateRef.current = onPickerUpdate;
  }, [onPickerUpdate]);

  const effectiveKey = (windyApiKey && windyApiKey.trim()) || DEFAULT_WINDY_API_KEY;

  const embedUrl = useMemo(() => {
    const lat = clampLat(location.lat).toFixed(4);
    const lon = normalizeLon(location.lon).toFixed(4);
    const resolvedProduct =
      embedOverlay === 'satellite' ? 'satellite' : embedProduct;
    return (
      `https://embed.windy.com/embed.html` +
      `?type=map&location=coordinates&metricRain=mm&metricTemp=%C2%B0C&metricWind=m/s` +
      `&zoom=6&overlay=${embedOverlay}&product=${resolvedProduct}&level=surface` +
      `&lat=${lat}&lon=${lon}&detailLat=${lat}&detailLon=${lon}` +
      `&marker=true&message=true`
    );
  }, [location.lat, location.lon, embedOverlay, embedProduct]);

  const getActiveLeafletMap = useCallback((): LeafletMap | null => {
    if (mode === 'windy' && windyApiRef.current) return windyApiRef.current.map;
    if (mode === 'fallback_leaflet' && fallbackMapRef.current) {
      return fallbackMapRef.current;
    }
    return null;
  }, [mode]);

  const handleSwitchViewMode = useCallback((nextMode: ViewMode) => {
    setViewMode(nextMode);
    if (nextMode === 'raypath_js') {
      setHasActivatedRaypath(true);
      setMode((prev) => (prev === 'idle' ? 'loading' : prev));
    }
  }, []);

  // 1. Lazily initialize Windy JS SDK once on first activation of 'raypath_js', or cleanly fall back on timeout/failure.
  useEffect(() => {
    if (!hasActivatedRaypath) return;
    const slotEl = windySlotRef.current;
    if (!slotEl) return;

    let cancelled = false;
    let cleanupHandlers: (() => void) | null = null;

    initWindySingleton(slotEl, location.lat, location.lon, effectiveKey)
      .then((api) => {
        if (cancelled) return;
        windyApiRef.current = api;
        lastCoordsRef.current = { lat: location.lat, lon: location.lon };
        pendingRecenterRef.current = false;

        // Query genuinely supported overlays for this API key
        const rawAllowed = api.store.getAllowed('overlay');
        const allowedSet = new Set(
          Array.isArray(rawAllowed)
            ? rawAllowed.filter((v): v is string => typeof v === 'string')
            : ['wind', 'temp', 'pressure'],
        );
        const filtered = PRIORITY_OVERLAYS.filter((item) =>
          allowedSet.has(item.id),
        );
        setAllowedOverlays(filtered);

        // Auto-select clouds on paid keys that permit cloud layers; otherwise keep universal wind
        if (allowedSet.has('clouds')) {
          try {
            api.store.set('overlay', 'clouds');
          } catch {
            // Stay on default overlay.
          }
        }

        const currentOvr = api.store.get('overlay');
        if (typeof currentOvr === 'string') {
          setActiveOverlay(currentOvr);
        }

        const refreshLevels = () => {
          const rawLevels = api.store.get('availLevels');
          const levelSet = new Set(
            Array.isArray(rawLevels)
              ? rawLevels.filter((v): v is string => typeof v === 'string')
              : [],
          );
          setAllowedLevels(PRIORITY_LEVELS.filter((item) => levelSet.has(item.id)));
          const curLvl = api.store.get('level');
          if (typeof curLvl === 'string') {
            setActiveLevel(curLvl);
          }
        };
        refreshLevels();

        // Subscribe to store overlay & level updates
        const handleOverlayStore = (nextVal: unknown) => {
          if (typeof nextVal === 'string') {
            setActiveOverlay(nextVal);
          }
          refreshLevels();
        };
        const handleLevelStore = (nextVal: unknown) => {
          if (typeof nextVal === 'string') {
            setActiveLevel(nextVal);
          }
        };
        api.store.on('overlay', handleOverlayStore);
        api.store.on('level', handleLevelStore);

        // Attach vector layer group
        const L = getWindyWindow().L;
        if (L) {
          const group = L.layerGroup();
          group.addTo(api.map);
          vectorLayerRef.current = group;
        }

        // Click anywhere on Windy map to trigger forecast at that coordinate
        const handleMapClick = (e: LeafletClickEvent) => {
          if (!e?.latlng) return;
          const target = e.originalEvent?.target as HTMLElement | null;
          if (
            target &&
            typeof target.closest === 'function' &&
            target.closest(
              '.wm-hud-interactive, .leaflet-popup, .leaflet-control, #bottom, #logo, #rhpane, #embed-zoom, .picker, .picker-content',
            )
          ) {
            return;
          }
          const nextLat = Number(clampLat(e.latlng.lat).toFixed(4));
          const nextLon = Number(normalizeLon(e.latlng.lng).toFixed(4));
          onSelectLocationRef.current(nextLat, nextLon);
        };
        api.map.on('click', handleMapClick);

        // Wire Windy Weather Picker live telemetry
        const emitPickerTelemetry = (coordsHint?: unknown) => {
          const picker = api.picker;
          if (!picker) return;
          try {
            const params = picker.getParams();
            const currentOverlay =
              (params?.overlay && String(params.overlay)) ||
              String(api.store.get('overlay') ?? 'clouds');

            const hintObj =
              coordsHint && typeof coordsHint === 'object'
                ? (coordsHint as { lat?: number; lon?: number })
                : undefined;

            const pLat =
              typeof params?.lat === 'number'
                ? params.lat
                : typeof hintObj?.lat === 'number'
                  ? hintObj.lat
                  : location.lat;
            const pLon =
              typeof params?.lon === 'number'
                ? params.lon
                : typeof hintObj?.lon === 'number'
                  ? hintObj.lon
                  : location.lon;

            const formatted = formatPickerValue(
              api,
              currentOverlay,
              params?.values,
            );

            setPickerOpen(true);
            setPickerSummary(`${currentOverlay.toUpperCase()} · ${formatted}`);
            onPickerUpdateRef.current?.({
              lat: Number(pLat.toFixed(4)),
              lon: Number(normalizeLon(pLon).toFixed(4)),
              overlay: currentOverlay,
              formattedValue: formatted,
              rawValues: params?.values ?? null,
            });
          } catch {
            // Ignore transient picker read failures.
          }
        };

        const handlePickerOpened = (payload?: unknown) => {
          emitPickerTelemetry(payload);
          globalThis.setTimeout(() => emitPickerTelemetry(payload), 160);
        };
        const handlePickerMoved = (payload?: unknown) => {
          emitPickerTelemetry(payload);
        };
        const handlePickerClosed = () => {
          setPickerOpen(false);
          setPickerSummary(null);
          onPickerUpdateRef.current?.(null);
        };

        if (api.picker) {
          api.picker.on('pickerOpened', handlePickerOpened);
          api.picker.on('pickerMoved', handlePickerMoved);
          api.picker.on('pickerClosed', handlePickerClosed);
        }

        cleanupHandlers = () => {
          try {
            api.store.off('overlay', handleOverlayStore);
            api.store.off('level', handleLevelStore);
            api.map.off('click', handleMapClick);
            if (api.picker) {
              api.picker.off('pickerOpened', handlePickerOpened);
              api.picker.off('pickerMoved', handlePickerMoved);
              api.picker.off('pickerClosed', handlePickerClosed);
            }
            if (vectorLayerRef.current) {
              api.map.removeLayer(vectorLayerRef.current);
              vectorLayerRef.current = null;
            }
          } catch {
            // Ignore cleanup errors on teardown.
          }
        };

        setMode('windy');
      })
      .catch((err) => {
        if (cancelled) return;
        const msg =
          err instanceof Error ? err.message : 'Windy Map API unavailable';
        setFallbackReason(msg);

        const L = getWindyWindow().L;
        if (L) {
          setMode('fallback_leaflet');
        } else {
          setMode('fallback_svg');
        }
      });

    return () => {
      cancelled = true;
      if (cleanupHandlers) {
        cleanupHandlers();
      }
    };
    // Intentionally initialize lazily on first raypath_js activation (or key change); location & event updates flow through dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActivatedRaypath, effectiveKey]);

  // 2. Fallback CartoDB Dark Matter Leaflet map (mounted ONLY if Windy failed while Leaflet loaded)
  useEffect(() => {
    if (mode !== 'fallback_leaflet') return;
    const container = fallbackSlotRef.current;
    const L = getWindyWindow().L;
    if (!container || !L) return;

    ensureFallbackLeafletCss();

    const map = L.map(container, {
      center: [location.lat, location.lon],
      zoom: 6,
      zoomControl: true,
      worldCopyJump: true,
    });

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
        maxZoom: 16,
      },
    ).addTo(map);

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 16,
        opacity: 0.72,
      },
    ).addTo(map);

    const group = L.layerGroup();
    group.addTo(map);
    vectorLayerRef.current = group;
    fallbackMapRef.current = map;
    lastCoordsRef.current = { lat: location.lat, lon: location.lon };

    const handleClick = (e: LeafletClickEvent) => {
      if (!e?.latlng) return;
      const target = e.originalEvent?.target as HTMLElement | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest('.wm-hud-interactive, .leaflet-popup, .leaflet-control')
      ) {
        return;
      }
      const nextLat = Number(clampLat(e.latlng.lat).toFixed(4));
      const nextLon = Number(normalizeLon(e.latlng.lng).toFixed(4));
      onSelectLocationRef.current(nextLat, nextLon);
    };
    map.on('click', handleClick);

    return () => {
      map.off('click', handleClick);
      vectorLayerRef.current = null;
      fallbackMapRef.current = null;
      map.remove();
    };
    // Initialize fallback Leaflet once when fallback_leaflet activates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 3. Keep map viewport smoothly synced whenever selected location changes
  useEffect(() => {
    const map = getActiveLeafletMap();
    if (!map) return;

    const prev = lastCoordsRef.current;
    if (
      prev &&
      Math.abs(prev.lat - location.lat) < 0.0005 &&
      Math.abs(prev.lon - location.lon) < 0.0005
    ) {
      return;
    }

    if (viewMode !== 'raypath_js') {
      pendingRecenterRef.current = true;
      return;
    }

    const jumpKm = prev
      ? approxDistanceKm(prev.lat, prev.lon, location.lat, location.lon)
      : 9999;

    lastCoordsRef.current = { lat: location.lat, lon: location.lon };
    pendingRecenterRef.current = false;
    try {
      if (jumpKm < 1400) {
        map.panTo([location.lat, location.lon], { animate: true, duration: 0.45 });
      } else {
        map.setView([location.lat, location.lon], Math.max(5, Math.min(7, map.getZoom() || 6)), {
          animate: true,
        });
      }
    } catch {
      // Ignore map view update errors.
    }
  }, [location.lat, location.lon, viewMode, getActiveLeafletMap]);

  // 3b. Invalidate Leaflet/Windy tile sizing cleanly whenever returning to Ray-Path mode
  useEffect(() => {
    if (viewMode !== 'raypath_js') return;
    const map = getActiveLeafletMap();
    if (!map) return;

    const syncVisibleMap = () => {
      try {
        map.invalidateSize(false);
        if (pendingRecenterRef.current) {
          pendingRecenterRef.current = false;
          lastCoordsRef.current = { lat: location.lat, lon: location.lon };
          map.setView(
            [location.lat, location.lon],
            Math.max(5, Math.min(7, map.getZoom() || 6)),
            { animate: false },
          );
        }
      } catch {
        // Ignore invalidate/recenter errors during transitions.
      }
    };

    const rafId = globalThis.requestAnimationFrame(syncVisibleMap);
    const timerId = globalThis.setTimeout(syncVisibleMap, 140);
    return () => {
      globalThis.cancelAnimationFrame(rafId);
      globalThis.clearTimeout(timerId);
    };
  }, [viewMode, mode, location.lat, location.lon, getActiveLeafletMap]);

  // 4. Sync Windy forecast timestamp whenever selected solar event changes
  useEffect(() => {
    if (mode !== 'windy' || !windyApiRef.current || !event) return;
    syncWindyTimestamp(windyApiRef.current, event.geometry.eventTimestampMs);
  }, [mode, event]);

  // 5. Render rich custom Leaflet vector overlays whenever location, event, or twilight scrubber changes
  useEffect(() => {
    const L = getWindyWindow().L;
    const group = vectorLayerRef.current;
    if (!L || !group) return;
    if (mode !== 'windy' && mode !== 'fallback_leaflet') return;

    renderVectorOverlays(L, group, location, event, selectedTwilightMin, locale);
  }, [mode, location, event, selectedTwilightMin, locale]);

  // 6. Keep map tile sizing crisp on container resize
  useEffect(() => {
    const targetEl = viewportRef.current ?? stageRef.current;
    if (!targetEl || typeof ResizeObserver === 'undefined') return;

    let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (timer) globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => {
        if (viewMode !== 'raypath_js') return;
        const map = getActiveLeafletMap();
        if (map) {
          try {
            map.invalidateSize(false);
          } catch {
            // Ignore resize invalidation errors.
          }
        }
      }, 120);
    });
    observer.observe(targetEl);

    return () => {
      if (timer) globalThis.clearTimeout(timer);
      observer.disconnect();
    };
  }, [viewMode, getActiveLeafletMap]);

  const handleSelectOverlay = useCallback((overlayId: string) => {
    const api = windyApiRef.current;
    if (!api) return;
    try {
      const allowed = api.store.getAllowed('overlay');
      if (Array.isArray(allowed) && !allowed.includes(overlayId)) {
        return;
      }
      api.store.set('overlay', overlayId);
      setActiveOverlay(overlayId);
    } catch {
      // Ignore unsupported overlay switch attempts.
    }
  }, []);

  const handleSelectLevel = useCallback((levelId: string) => {
    const api = windyApiRef.current;
    if (!api) return;
    try {
      const avail = api.store.get('availLevels');
      if (Array.isArray(avail) && !avail.includes(levelId)) {
        return;
      }
      api.store.set('level', levelId);
      setActiveLevel(levelId);
    } catch {
      // Ignore unsupported level switch attempts.
    }
  }, []);

  const handleCenterLocation = useCallback(() => {
    const map = getActiveLeafletMap();
    if (!map) return;
    try {
      map.setView([location.lat, location.lon], 6, { animate: true });
    } catch {
      // Ignore view errors.
    }
  }, [getActiveLeafletMap, location.lat, location.lon]);

  const handleFitRayPath = useCallback(() => {
    const map = getActiveLeafletMap();
    if (!map || !event || event.columns.length < 2) {
      handleCenterLocation();
      return;
    }

    const refLon = location.lon;
    let minLat = location.lat;
    let maxLat = location.lat;
    let minLon = refLon;
    let maxLon = refLon;

    for (const col of event.columns) {
      const lon = unwrapLonNear(col.lon, refLon);
      minLat = Math.min(minLat, col.lat);
      maxLat = Math.max(maxLat, col.lat);
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
    }

    try {
      map.fitBounds(
        [
          [minLat, minLon],
          [maxLat, maxLon],
        ],
        { padding: [56, 56], maxZoom: 7 },
      );
    } catch {
      handleCenterLocation();
    }
  }, [getActiveLeafletMap, event, location.lat, location.lon, handleCenterLocation]);

  const handleSyncEventTime = useCallback(() => {
    if (!windyApiRef.current || !event) return;
    syncWindyTimestamp(windyApiRef.current, event.geometry.eventTimestampMs);
  }, [event]);

  const handleTogglePicker = useCallback(() => {
    const api = windyApiRef.current;
    if (!api?.picker) return;
    try {
      if (pickerOpen) {
        api.picker.close();
        setPickerOpen(false);
        setPickerSummary(null);
        onPickerUpdateRef.current?.(null);
      } else {
        api.picker.open({ lat: location.lat, lon: location.lon });
        setPickerOpen(true);
      }
    } catch {
      // Ignore picker errors.
    }
  }, [pickerOpen, location.lat, location.lon]);

  const activePoint = useMemo(
    () => getActiveTimelinePoint(event, selectedTwilightMin),
    [event, selectedTwilightMin],
  );

  const isFallback = mode === 'fallback_leaflet' || mode === 'fallback_svg';
  const isRaypathLoading = viewMode === 'raypath_js' && (mode === 'loading' || mode === 'idle');

  const stageClass = [
    'windy-stage',
    isRaypathLoading ? 'windy-stage--loading' : '',
    viewMode === 'raypath_js' && isFallback ? 'windy-stage--fallback' : '',
    viewMode === 'clouds_embed' ? 'windy-stage--clouds-embed' : 'windy-stage--raypath',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const statusLabel =
    mode === 'windy'
      ? locale === 'zh'
        ? 'WINDY 实时气象'
        : 'WINDY LIVE'
      : mode === 'loading' || mode === 'idle'
        ? locale === 'zh'
          ? '正在连接 WINDY'
          : 'LOADING WINDY'
        : locale === 'zh'
          ? '备用暗色底图'
          : 'FALLBACK MAP';

  const isSunriseEvent = event?.geometry.kind === 'sunrise';
  const embedLocationLabel =
    locale === 'zh' && location.nameZh ? location.nameZh : location.name;

  return (
    <div ref={stageRef} className={stageClass}>
      {/* Compact Observatory Map Header Bar — sits outside iframe/canvas so it NEVER overlaps Windy controls */}
      <div className="wm-header-bar">
        <div
          className="wm-mode-switch"
          role="tablist"
          aria-label={locale === 'zh' ? '地图视图模式' : 'Map view mode'}
        >
          <button
            id="map-mode-clouds"
            type="button"
            role="tab"
            aria-selected={viewMode === 'clouds_embed'}
            className={`wm-mode-btn ${
              viewMode === 'clouds_embed' ? 'wm-mode-btn--active' : ''
            }`}
            onClick={() => handleSwitchViewMode('clouds_embed')}
          >
            <Cloud size={14} aria-hidden="true" />
            <span>
              {locale === 'zh'
                ? 'Windy 云图 (ECMWF/GFS)'
                : 'Windy Clouds (ECMWF/GFS)'}
            </span>
          </button>

          <button
            id="map-mode-raypath"
            type="button"
            role="tab"
            aria-selected={viewMode === 'raypath_js'}
            className={`wm-mode-btn ${
              viewMode === 'raypath_js' ? 'wm-mode-btn--active' : ''
            }`}
            onClick={() => handleSwitchViewMode('raypath_js')}
          >
            <Compass size={14} aria-hidden="true" />
            <span>
              {locale === 'zh' ? '650km 光路与高空风' : 'Ray-Path & Upper Wind'}
            </span>
          </button>
        </div>

        {viewMode === 'clouds_embed' ? (
          <div
            className="wm-embed-controls"
            role="toolbar"
            aria-label={locale === 'zh' ? '云量图层与数值模式' : 'Cloud overlay & forecast model'}
          >
            <div className="wm-pill-group">
              {EMBED_OVERLAYS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`wm-pill-btn ${
                    embedOverlay === item.id ? 'wm-pill-btn--active' : ''
                  }`}
                  onClick={() => setEmbedOverlay(item.id)}
                >
                  {locale === 'zh' ? item.labelZh : item.labelEn}
                </button>
              ))}
            </div>

            {embedOverlay !== 'satellite' && (
              <>
                <span className="wm-header-divider" aria-hidden="true" />
                <div
                  className="wm-pill-group wm-model-group"
                  role="group"
                  aria-label={locale === 'zh' ? '数值气象模式' : 'Numerical weather model'}
                >
                  {EMBED_MODELS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`wm-pill-btn wm-pill-btn--model ${
                        embedProduct === m.id ? 'wm-pill-btn--model-active' : ''
                      }`}
                      onClick={() => setEmbedProduct(m.id)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="wm-raypath-header-meta">
            <span className="wm-header-meta-text">
              {event
                ? locale === 'zh'
                  ? `太阳方位 ${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir} · 点击地图任一点测算`
                  : `Solar Ray ${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir} · Click map to forecast`
                : locale === 'zh'
                  ? '650km 测地线光路与高空风场'
                  : '650km Geodesic Ray & Upper Wind'}
            </span>
          </div>
        )}
      </div>

      {/* 540px Interactive Observatory Map Viewport */}
      <div ref={viewportRef} className="wm-viewport">
        {/* Mode 1: Official Windy Cloud Distribution Embed (ECMWF / GFS / Satellite) */}
        <div
          className={`wm-embed-pane ${
            viewMode === 'clouds_embed' ? '' : 'wm-embed-pane--hidden'
          }`}
          aria-hidden={viewMode !== 'clouds_embed'}
        >
          <iframe
            className="wm-embed-iframe"
            src={embedUrl}
            title={
              locale === 'zh'
                ? `Windy 实时云量分布 · ${embedLocationLabel}`
                : `Windy Live Cloud Distribution · ${embedLocationLabel}`
            }
            loading="eager"
            allowFullScreen
          />

          {event && (
            <div className="wm-compass-pill" aria-live="polite">
              <AzimuthCompassDial azimuthDeg={event.geometry.azimuthDeg} />
              <div className="wm-compass-copy">
                <div className="wm-compass-heading">
                  <span className="wm-compass-bearing">
                    {Math.round(event.geometry.azimuthDeg)}° {event.geometry.compassDir}
                  </span>
                  <span className="wm-compass-event-tag">
                    {isSunriseEvent
                      ? locale === 'zh'
                        ? `日出 ${event.geometry.localTimeStr}`
                        : `Sunrise ${event.geometry.localTimeStr}`
                      : locale === 'zh'
                        ? `日落 ${event.geometry.localTimeStr}`
                        : `Sunset ${event.geometry.localTimeStr}`}
                  </span>
                </div>
                <div className="wm-compass-caption">
                  {isSunriseEvent
                    ? locale === 'zh'
                      ? '日出方位 — 沿此方向查看上游遮挡云'
                      : 'Sunrise Direction — Check upwind clouds along this bearing'
                    : locale === 'zh'
                      ? '日落方位 — 沿此方向查看上游遮挡云'
                      : 'Sunset Direction — Check upwind clouds along this bearing'}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Mode 2: Lazy-Initialized Windy Map Forecast JS SDK + 650km Solar Azimuth Ray */}
        <div
          className={`wm-raypath-pane ${
            viewMode === 'raypath_js' ? '' : 'wm-raypath-pane--hidden'
          }`}
          aria-hidden={viewMode !== 'raypath_js'}
        >
          {/* Persistent Windy native host container */}
          <div
            ref={windySlotRef}
            className={`wm-canvas-slot ${isFallback ? 'wm-canvas-slot--hidden' : ''}`}
          />

          {/* Fallback Leaflet dark map container (only active when Windy failed) */}
          {mode === 'fallback_leaflet' && (
            <div ref={fallbackSlotRef} className="wm-fallback-leaflet" />
          )}

          {/* Offline SVG Geodesic Radar fallback (only when both Windy & Leaflet CDN failed) */}
          {mode === 'fallback_svg' && (
            <OfflineAzimuthRadar
              location={location}
              event={event}
              selectedTwilightMin={selectedTwilightMin}
              locale={locale}
              onSelectLocation={onSelectLocation}
            />
          )}

          {/* Initial loading veil */}
          {isRaypathLoading && (
            <div className="wm-loading-veil" aria-live="polite">
              <div className="wm-spinner" />
              <div className="wm-loading-text">
                {locale === 'zh'
                  ? '正在加载 Windy 650km 光路与高空风场…'
                  : 'Initializing Windy Ray-Path & Upper Wind…'}
              </div>
            </div>
          )}

          {/* Floating Observatory HUD */}
          <div className="wm-hud">
            {/* Top-left: Allowed Windy overlay switcher pills */}
            {mode === 'windy' && allowedOverlays.length > 0 && (
              <div
                className="wm-layer-bar wm-hud-interactive"
                role="toolbar"
                aria-label={locale === 'zh' ? '气象图层切换' : 'Weather overlay layers'}
                onClick={(e) => e.stopPropagation()}
              >
                <span className="wm-layer-icon" aria-hidden="true">
                  <Layers size={13} />
                </span>
                {allowedOverlays.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`wm-layer-btn ${
                      activeOverlay === item.id ? 'wm-layer-btn--active' : ''
                    }`}
                    onClick={() => handleSelectOverlay(item.id)}
                  >
                    {locale === 'zh' ? item.labelZh : item.labelEn}
                  </button>
                ))}
                {allowedLevels.length > 1 && (
                  <>
                    <span className="wm-layer-divider" aria-hidden="true" />
                    {allowedLevels.map((lvl) => (
                      <button
                        key={lvl.id}
                        type="button"
                        className={`wm-layer-btn ${
                          activeLevel === lvl.id ? 'wm-layer-btn--active' : ''
                        }`}
                        onClick={() => handleSelectLevel(lvl.id)}
                        title={
                          locale === 'zh'
                            ? `切换高空气压层 ${lvl.labelZh}`
                            : `Switch altitude pressure level (${lvl.labelEn})`
                        }
                      >
                        {locale === 'zh' ? lvl.labelZh : lvl.labelEn}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            {/* Fallback non-blocking status notice */}
            {isFallback && (
              <div
                className="wm-fallback-banner wm-hud-interactive"
                role="status"
                onClick={(e) => e.stopPropagation()}
              >
                <AlertTriangle size={14} />
                <span>
                  {locale === 'zh'
                    ? 'Windy 实时图层暂不可用，已切换至暗色矢量底图（太阳方位角射线与点击预测均正常工作）。'
                    : 'Windy live layer unavailable — switched to interactive dark basemap with full ray-path & click forecasting.'}
                  {fallbackReason ? ` (${fallbackReason})` : ''}
                </span>
              </div>
            )}

            {/* Top-right: Windy live status badge + picker readout */}
            <div
              className="wm-top-right wm-hud-interactive"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="wm-status-badge">
                <span
                  className={`wm-status-dot ${
                    mode === 'windy'
                      ? 'wm-status-dot--live'
                      : mode === 'loading' || mode === 'idle'
                        ? 'wm-status-dot--loading'
                        : 'wm-status-dot--fallback'
                  }`}
                />
                <span>{statusLabel}</span>
              </div>
              {pickerSummary && mode === 'windy' && (
                <div className="wm-picker-chip" title={pickerSummary}>
                  <Target size={12} />
                  <span>{pickerSummary}</span>
                </div>
              )}
            </div>

            {/* Bottom-left: Solar Azimuth Legend + Controls + Click Hint */}
            <div
              className="wm-bottom-left wm-hud-interactive"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="wm-legend-card">
                <span className="wm-legend-item">
                  <span className="wm-swatch-line" />
                  <span>{locale === 'zh' ? '650km 太阳射线' : '650km Solar Ray'}</span>
                </span>
                <span className="wm-legend-item">
                  <span className="wm-swatch-glow" />
                  <span>
                    {locale === 'zh' ? '受照霞光带' : 'Illuminated Zone'}
                    {activePoint &&
                    activePoint.illuminatedMinKm !== null &&
                    activePoint.illuminatedMaxKm !== null
                      ? ` (${Math.round(activePoint.illuminatedMinKm)}–${Math.round(activePoint.illuminatedMaxKm)}km)`
                      : ''}
                  </span>
                </span>
                <span className="wm-legend-item">
                  <span className="wm-swatch-dot wm-swatch-dot--clear" />
                  <span>{locale === 'zh' ? '晴窗' : 'Clear'}</span>
                </span>
                <span className="wm-legend-item">
                  <span className="wm-swatch-dot wm-swatch-dot--optimal" />
                  <span>{locale === 'zh' ? '霞幕' : 'Canvas'}</span>
                </span>
                <span className="wm-legend-item">
                  <span className="wm-swatch-dot wm-swatch-dot--block" />
                  <span>{locale === 'zh' ? '遮挡' : 'Block'}</span>
                </span>
                {event && (
                  <span className="wm-legend-bearing">
                    {Math.round(event.geometry.azimuthDeg)}° {event.geometry.compassDir}
                  </span>
                )}
              </div>

              <div className="wm-action-row">
                <button
                  type="button"
                  className="wm-action-btn"
                  onClick={handleCenterLocation}
                  disabled={mode === 'loading' || mode === 'idle' || mode === 'fallback_svg'}
                >
                  <Crosshair size={13} />
                  <span>{locale === 'zh' ? '定位观测点' : 'Center Location'}</span>
                </button>

                {event && mode !== 'fallback_svg' && (
                  <button
                    type="button"
                    className="wm-action-btn"
                    onClick={handleFitRayPath}
                    disabled={mode === 'loading' || mode === 'idle'}
                  >
                    <Maximize2 size={13} />
                    <span>{locale === 'zh' ? '全景 650km' : 'Fit 650km Ray'}</span>
                  </button>
                )}

                {mode === 'windy' && event && (
                  <button
                    type="button"
                    className="wm-action-btn"
                    onClick={handleSyncEventTime}
                  >
                    <Clock size={13} />
                    <span>
                      {locale === 'zh'
                        ? `同步时刻 ${event.geometry.localTimeStr}`
                        : `Sync Event ${event.geometry.localTimeStr}`}
                    </span>
                  </button>
                )}

                {mode === 'windy' && (
                  <button
                    type="button"
                    className={`wm-action-btn ${pickerOpen ? 'wm-action-btn--active' : ''}`}
                    onClick={handleTogglePicker}
                  >
                    <Target size={13} />
                    <span>
                      {locale === 'zh'
                        ? pickerOpen
                          ? '关闭探针'
                          : '气象探针'
                        : pickerOpen
                          ? 'Hide Picker'
                          : 'Weather Picker'}
                    </span>
                  </button>
                )}

                <span className="wm-hint-pill">
                  <MapPin size={12} />
                  <span>
                    {locale === 'zh'
                      ? '点击地图任意位置预测霞光'
                      : 'Click anywhere on map to forecast'}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default WindyMap;
