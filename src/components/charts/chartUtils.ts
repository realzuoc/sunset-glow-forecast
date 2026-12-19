import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import {
  PRESSURE_LEVELS,
  STANDARD_PRESSURE_ALTITUDE_KM,
} from '../../engine/types';
import type {
  AodGrade,
  BrightnessClass,
  GlowTimelinePoint,
  Locale,
  VividnessTier,
} from '../../engine/types';

export interface ContainerSize {
  width: number;
  height: number;
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function finiteOr(val: number | null | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

/**
 * Observe container dimensions via ResizeObserver with safe fallback.
 */
export function useContainerSize(
  ref: RefObject<HTMLElement | null>,
  fallbackWidth = 640,
  fallbackHeight = 360,
): ContainerSize {
  const [size, setSize] = useState<ContainerSize>({
    width: fallbackWidth,
    height: fallbackHeight,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = (w: number, h: number) => {
      const nextW = Math.max(0, Math.round(w));
      const nextH = Math.max(0, Math.round(h));
      setSize((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH },
      );
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      update(rect.width, rect.height);
    }

    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const box = entry.contentRect;
        update(box.width, box.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}

/**
 * Binary search bracket for a sorted ascending numeric array.
 */
export function findBracket(
  arr: readonly number[],
  value: number,
): [number, number, number] {
  const n = arr.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1 || value <= arr[0]) return [0, 0, 0];
  if (value >= arr[n - 1]) return [n - 1, n - 1, 0];

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= value) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const span = arr[hi] - arr[lo];
  const t = span > 1e-9 ? clamp((value - arr[lo]) / span, 0, 1) : 0;
  return [lo, hi, t];
}

export function interpolate1D(
  xs: readonly number[],
  ys: readonly number[],
  x: number,
): number {
  const n = Math.min(xs.length, ys.length);
  if (n === 0) return 0;
  if (n === 1) return finiteOr(ys[0], 0);
  const [i0, i1, t] = findBracket(xs, x);
  const y0 = finiteOr(ys[i0], 0);
  const y1 = finiteOr(ys[i1], y0);
  return lerp(y0, y1, t);
}

/**
 * Bilinear sample of a 2D grid indexed as grid[yIdx][xIdx].
 */
export function bilinearSample(
  grid: readonly (readonly number[])[],
  xs: readonly number[],
  ys: readonly number[],
  x: number,
  y: number,
): number {
  if (grid.length === 0 || xs.length === 0 || ys.length === 0) return 0;
  const [ix0, ix1, tx] = findBracket(xs, x);
  const [iy0, iy1, ty] = findBracket(ys, y);

  const row0 = grid[Math.min(iy0, grid.length - 1)];
  const row1 = grid[Math.min(iy1, grid.length - 1)];
  if (!row0 || !row1 || row0.length === 0 || row1.length === 0) return 0;

  const c0 = Math.min(ix0, row0.length - 1);
  const c1 = Math.min(ix1, row0.length - 1);
  const c0b = Math.min(ix0, row1.length - 1);
  const c1b = Math.min(ix1, row1.length - 1);

  const v00 = finiteOr(row0[c0], 0);
  const v10 = finiteOr(row0[c1], v00);
  const v01 = finiteOr(row1[c0b], v00);
  const v11 = finiteOr(row1[c1b], v01);

  const top = lerp(v00, v10, tx);
  const bot = lerp(v01, v11, tx);
  return lerp(top, bot, ty);
}

export interface AxisLookup {
  i0: Int16Array;
  i1: Int16Array;
  t: Float32Array;
}

/**
 * Precomputes grid brackets for every pixel along an axis so full-frame
 * bilinear ImageData rendering completes in a few milliseconds.
 */
export function buildAxisLookup(
  coords: readonly number[],
  pixelCount: number,
  domainMin: number,
  domainMax: number,
  invert = false,
): AxisLookup {
  const count = Math.max(0, pixelCount);
  const i0 = new Int16Array(count);
  const i1 = new Int16Array(count);
  const t = new Float32Array(count);
  const span = domainMax - domainMin;

  for (let p = 0; p < count; p++) {
    const frac = count > 1 ? (p + 0.5) / count : 0.5;
    const val = invert
      ? domainMax - frac * span
      : domainMin + frac * span;
    const [a, b, w] = findBracket(coords, val);
    i0[p] = a;
    i1[p] = b;
    t[p] = w;
  }
  return { i0, i1, t };
}

/**
 * Approximate standard atmospheric pressure (hPa) from altitude (km)
 * via log-linear interpolation of SunsetBot Table 1.1 pressure levels.
 */
export function altitudeToApproxPressureHpa(altKm: number): number {
  const alts = PRESSURE_LEVELS.map((p) => STANDARD_PRESSURE_ALTITUDE_KM[p]);
  const logPs = PRESSURE_LEVELS.map((p) => Math.log(p));

  if (altKm <= alts[0]) {
    const slope = (logPs[1] - logPs[0]) / (alts[1] - alts[0]);
    return Math.exp(logPs[0] + slope * (altKm - alts[0]));
  }
  const last = alts.length - 1;
  if (altKm >= alts[last]) {
    const slope = (logPs[last] - logPs[last - 1]) / (alts[last] - alts[last - 1]);
    return Math.exp(logPs[last] + slope * (altKm - alts[last]));
  }

  const [i0, i1, t] = findBracket(alts, altKm);
  return Math.exp(lerp(logPs[i0], logPs[i1], t));
}

type Pt2 = [number, number];
type Seg2 = [Pt2, Pt2];

/**
 * Marching-squares contour extraction with saddle disambiguation,
 * polyline chaining, and gentle Chaikin smoothing for publication-grade curves.
 */
export function extractContourPolylines(
  grid: readonly (readonly number[])[],
  xs: readonly number[],
  ys: readonly number[],
  level: number,
  smoothPasses = 1,
): Pt2[][] {
  const ny = Math.min(grid.length, ys.length);
  const nx = xs.length;
  if (ny < 2 || nx < 2) return [];

  const segments: Seg2[] = [];

  const interpEdge = (
    xA: number,
    yA: number,
    vA: number,
    xB: number,
    yB: number,
    vB: number,
  ): Pt2 => {
    const dv = vB - vA;
    const frac = Math.abs(dv) > 1e-9 ? clamp((level - vA) / dv, 0, 1) : 0.5;
    return [lerp(xA, xB, frac), lerp(yA, yB, frac)];
  };

  for (let iy = 0; iy < ny - 1; iy++) {
    const row0 = grid[iy];
    const row1 = grid[iy + 1];
    if (!row0 || !row1) continue;
    const y0 = ys[iy];
    const y1 = ys[iy + 1];

    for (let ix = 0; ix < nx - 1; ix++) {
      if (ix + 1 >= row0.length || ix + 1 >= row1.length) continue;
      const v00 = row0[ix];
      const v10 = row0[ix + 1];
      const v11 = row1[ix + 1];
      const v01 = row1[ix];
      if (
        !Number.isFinite(v00) ||
        !Number.isFinite(v10) ||
        !Number.isFinite(v11) ||
        !Number.isFinite(v01)
      ) {
        continue;
      }

      const code =
        (v00 >= level ? 1 : 0) |
        (v10 >= level ? 2 : 0) |
        (v11 >= level ? 4 : 0) |
        (v01 >= level ? 8 : 0);

      if (code === 0 || code === 15) continue;

      const x0 = xs[ix];
      const x1 = xs[ix + 1];

      const edgePt = (e: number): Pt2 => {
        switch (e) {
          case 0:
            return interpEdge(x0, y0, v00, x1, y0, v10);
          case 1:
            return interpEdge(x1, y0, v10, x1, y1, v11);
          case 2:
            return interpEdge(x0, y1, v01, x1, y1, v11);
          default:
            return interpEdge(x0, y0, v00, x0, y1, v01);
        }
      };

      const pushPair = (eA: number, eB: number) => {
        const pA = edgePt(eA);
        const pB = edgePt(eB);
        if (Math.hypot(pA[0] - pB[0], pA[1] - pB[1]) > 1e-6) {
          segments.push([pA, pB]);
        }
      };

      switch (code) {
        case 1:
          pushPair(3, 0);
          break;
        case 2:
          pushPair(0, 1);
          break;
        case 3:
          pushPair(3, 1);
          break;
        case 4:
          pushPair(1, 2);
          break;
        case 5: {
          const vc = (v00 + v10 + v11 + v01) * 0.25;
          if (vc >= level) {
            pushPair(3, 2);
            pushPair(0, 1);
          } else {
            pushPair(3, 0);
            pushPair(1, 2);
          }
          break;
        }
        case 6:
          pushPair(0, 2);
          break;
        case 7:
          pushPair(3, 2);
          break;
        case 8:
          pushPair(2, 3);
          break;
        case 9:
          pushPair(2, 0);
          break;
        case 10: {
          const vc = (v00 + v10 + v11 + v01) * 0.25;
          if (vc >= level) {
            pushPair(0, 3);
            pushPair(2, 1);
          } else {
            pushPair(0, 1);
            pushPair(2, 3);
          }
          break;
        }
        case 11:
          pushPair(2, 1);
          break;
        case 12:
          pushPair(1, 3);
          break;
        case 13:
          pushPair(1, 0);
          break;
        case 14:
          pushPair(0, 3);
          break;
        default:
          break;
      }
    }
  }

  if (segments.length === 0) return [];

  // Chain segments into continuous polylines
  const xSpan = Math.max(1e-6, xs[nx - 1] - xs[0]);
  const ySpan = Math.max(1e-6, ys[ny - 1] - ys[0]);
  const keyOf = (pt: Pt2): string => {
    const kx = Math.round(((pt[0] - xs[0]) / xSpan) * 20000);
    const ky = Math.round(((pt[1] - ys[0]) / ySpan) * 20000);
    return `${kx},${ky}`;
  };

  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number) => {
    const list = adj.get(k);
    if (list) list.push(idx);
    else adj.set(k, [idx]);
  };

  segments.forEach((seg, idx) => {
    addAdj(keyOf(seg[0]), idx);
    addAdj(keyOf(seg[1]), idx);
  });

  const used = new Uint8Array(segments.length);
  const polylines: Pt2[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Pt2[] = [segments[i][0], segments[i][1]];

    // Extend forward
    let growing = true;
    while (growing) {
      growing = false;
      const tail = chain[chain.length - 1];
      const candidates = adj.get(keyOf(tail));
      if (!candidates) break;
      for (const ci of candidates) {
        if (used[ci]) continue;
        used[ci] = 1;
        const [a, b] = segments[ci];
        chain.push(keyOf(a) === keyOf(tail) ? b : a);
        growing = true;
        break;
      }
    }

    // Extend backward
    growing = true;
    while (growing) {
      growing = false;
      const head = chain[0];
      const candidates = adj.get(keyOf(head));
      if (!candidates) break;
      for (const ci of candidates) {
        if (used[ci]) continue;
        used[ci] = 1;
        const [a, b] = segments[ci];
        chain.unshift(keyOf(a) === keyOf(head) ? b : a);
        growing = true;
        break;
      }
    }

    polylines.push(chain);
  }

  if (smoothPasses <= 0) return polylines;

  return polylines.map((line) => {
    if (line.length < 3) return line;
    let pts = line;
    const closed =
      Math.hypot(
        (pts[0][0] - pts[pts.length - 1][0]) / xSpan,
        (pts[0][1] - pts[pts.length - 1][1]) / ySpan,
      ) < 1e-3;

    for (let pass = 0; pass < smoothPasses; pass++) {
      const next: Pt2[] = [];
      if (!closed) next.push(pts[0]);
      for (let j = 0; j < pts.length - 1; j++) {
        const p0 = pts[j];
        const p1 = pts[j + 1];
        next.push([
          p0[0] * 0.75 + p1[0] * 0.25,
          p0[1] * 0.75 + p1[1] * 0.25,
        ]);
        next.push([
          p0[0] * 0.25 + p1[0] * 0.75,
          p0[1] * 0.25 + p1[1] * 0.75,
        ]);
      }
      if (!closed) {
        next.push(pts[pts.length - 1]);
      } else if (next.length > 0) {
        next.push(next[0]);
      }
      pts = next;
    }
    return pts;
  });
}

interface ColorStop {
  v: number;
  r: number;
  g: number;
  b: number;
}

/**
 * SunsetBot authentic RH + Cloud color ramp tuned for high-contrast
 * Atmospheric Observatory dark backdrop:
 * dry (<40%) warm muted ochre/taupe -> 50-75% olive/sage ->
 * 80-90% emerald-teal -> >92% luminous sky-cyan/cobalt cloud saturation.
 */
const RH_STOPS: readonly ColorStop[] = [
  { v: 0, r: 30, g: 27, b: 29 },
  { v: 18, r: 58, g: 48, b: 39 },
  { v: 36, r: 96, g: 79, b: 56 },
  { v: 50, r: 112, g: 103, b: 64 },
  { v: 64, r: 86, g: 116, b: 74 },
  { v: 76, r: 50, g: 132, b: 108 },
  { v: 85, r: 39, g: 158, b: 156 },
  { v: 92, r: 62, g: 184, b: 222 },
  { v: 97, r: 116, g: 208, b: 248 },
  { v: 100, r: 176, g: 229, b: 255 },
];

const CLOUD_STOPS: readonly ColorStop[] = [
  { v: 0, r: 15, g: 20, b: 29 },
  { v: 12, r: 22, g: 31, b: 46 },
  { v: 30, r: 42, g: 64, b: 96 },
  { v: 55, r: 84, g: 126, b: 168 },
  { v: 78, r: 152, g: 188, b: 222 },
  { v: 92, r: 210, g: 228, b: 245 },
  { v: 100, r: 240, g: 247, b: 255 },
];

function sampleColorStops(
  stops: readonly ColorStop[],
  value: number,
): [number, number, number] {
  const v = clamp(value, 0, 100);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (v <= b.v) {
      const t = b.v > a.v ? (v - a.v) / (b.v - a.v) : 0;
      return [
        Math.round(lerp(a.r, b.r, t)),
        Math.round(lerp(a.g, b.g, t)),
        Math.round(lerp(a.b, b.b, t)),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last.r, last.g, last.b];
}

export function sampleFieldColor(
  rh: number,
  cloud: number,
  mode: 'rh_cloud' | 'cloud',
): [number, number, number] {
  if (mode === 'cloud') {
    return sampleColorStops(CLOUD_STOPS, cloud);
  }
  const base = sampleColorStops(RH_STOPS, rh);
  if (cloud <= 35) return base;

  // Enhance cloud-bearing cells (>35% cloud fraction) with luminous sky-cyan/ice lift
  const boost = clamp((cloud - 35) / 65, 0, 1);
  const strength = boost * boost * 0.62 + boost * 0.2;
  const targetR = lerp(115, 224, boost);
  const targetG = lerp(208, 240, boost);
  const targetB = lerp(248, 255, boost);

  return [
    Math.round(lerp(base[0], targetR, strength)),
    Math.round(lerp(base[1], targetG, strength)),
    Math.round(lerp(base[2], targetB, strength)),
  ];
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  } else if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [247, 176, 69];
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

export function findClosestTimelinePoint(
  timeline: readonly GlowTimelinePoint[],
  twilightMin: number,
): GlowTimelinePoint | null {
  if (timeline.length === 0) return null;
  let best = timeline[0];
  let bestDist = Math.abs(best.twilightMin - twilightMin);
  for (let i = 1; i < timeline.length; i++) {
    const dist = Math.abs(timeline[i].twilightMin - twilightMin);
    if (dist < bestDist) {
      bestDist = dist;
      best = timeline[i];
    }
  }
  return best;
}

export function formatSignedOffsetMin(signedOffsetMin: number): string {
  const rounded = Math.round(signedOffsetMin);
  if (rounded === 0) return '0m';
  return rounded > 0 ? `+${rounded}m` : `${rounded}m`;
}

export function getBrightnessClassLabel(
  cls: BrightnessClass,
  locale: Locale,
): string {
  if (locale === 'zh') {
    switch (cls) {
      case 'bright':
        return '明亮';
      case 'smoldering':
        return '闷烧';
      case 'dim':
        return '微弱';
      case 'invisible':
        return '不可见';
    }
  }
  switch (cls) {
    case 'bright':
      return 'Bright';
    case 'smoldering':
      return 'Smoldering';
    case 'dim':
      return 'Faint';
    case 'invisible':
      return 'Dark';
  }
}

export function getBrightnessClassColor(cls: BrightnessClass): string {
  switch (cls) {
    case 'bright':
      return 'var(--accent-amber)';
    case 'smoldering':
      return 'var(--accent-vermilion)';
    case 'dim':
      return 'var(--accent-ochre)';
    case 'invisible':
      return 'var(--text-muted)';
  }
}

export interface AodGradeMeta {
  grade: AodGrade;
  label: string;
  color: string;
  bg: string;
}

/** SunsetBot Table 2.3 550nm AOD air-clarity classification */
export function getAodGradeMeta(aod550: number, locale: Locale): AodGradeMeta {
  const val = finiteOr(aod550, 0);
  if (val < 0.05) {
    return {
      grade: 'crystal',
      label: locale === 'zh' ? '极清澈' : 'Crystal',
      color: 'var(--accent-cyan)',
      bg: 'var(--accent-cyan-soft)',
    };
  }
  if (val < 0.15) {
    return {
      grade: 'very_clear',
      label: locale === 'zh' ? '很清澈' : 'Very Clear',
      color: 'var(--accent-emerald)',
      bg: 'var(--accent-emerald-soft)',
    };
  }
  if (val < 0.30) {
    return {
      grade: 'clear',
      label: locale === 'zh' ? '较清澈' : 'Clear',
      color: 'hsl(126, 44%, 56%)',
      bg: 'hsla(126, 44%, 56%, 0.14)',
    };
  }
  if (val < 0.50) {
    return {
      grade: 'moderate',
      label: locale === 'zh' ? '轻霾' : 'Moderate',
      color: 'var(--accent-amber)',
      bg: 'var(--accent-amber-soft)',
    };
  }
  if (val < 0.80) {
    return {
      grade: 'hazy',
      label: locale === 'zh' ? '中度霾' : 'Hazy',
      color: 'var(--accent-vermilion)',
      bg: 'var(--accent-vermilion-soft)',
    };
  }
  return {
    grade: 'severe',
    label: locale === 'zh' ? '重度污染' : 'Severe',
    color: 'var(--accent-crimson)',
    bg: 'var(--accent-crimson-soft)',
  };
}

export function getVividnessTierLabel(tier: VividnessTier, locale: Locale): string {
  if (locale === 'zh') {
    switch (tier) {
      case 'none':
        return '无霞';
      case 'faint':
        return '微霞';
      case 'small':
        return '小烧';
      case 'small_mod':
        return '小中烧';
      case 'moderate':
        return '中烧';
      case 'mod_big':
        return '中大烧';
      case 'imperfect_big':
        return '欠佳大烧';
      case 'typical_big':
        return '典型大烧';
      case 'premium_big':
        return '绝品大烧';
      case 'century':
        return '世纪大烧';
    }
  }
  switch (tier) {
    case 'none':
      return 'None';
    case 'faint':
      return 'Faint';
    case 'small':
      return 'Small';
    case 'small_mod':
      return 'Mild';
    case 'moderate':
      return 'Moderate';
    case 'mod_big':
      return 'Strong';
    case 'imperfect_big':
      return 'Imperfect Big';
    case 'typical_big':
      return 'Classic Big';
    case 'premium_big':
      return 'Premium';
    case 'century':
      return 'Century';
  }
}

export function formatCoordPair(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(finiteOr(lat, 0)).toFixed(2)}°${ns}, ${Math.abs(finiteOr(lon, 0)).toFixed(2)}°${ew}`;
}

export const MONO_FONT_FAMILY =
  "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
export const SANS_FONT_FAMILY =
  "'Plus Jakarta Sans', 'Noto Sans SC', -apple-system, BlinkMacSystemFont, sans-serif";

export interface PillOptions {
  bg?: string;
  border?: string;
  color?: string;
  fontSize?: number;
  padX?: number;
  padY?: number;
  align?: 'left' | 'center' | 'right';
}

/**
 * Draws a crisp micro-pill badge on a 2D canvas so inline contour labels
 * remain legible over any heatmap gradient.
 */
export function drawCanvasPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  opts: PillOptions = {},
): void {
  const {
    bg = 'rgba(13, 17, 24, 0.86)',
    border = 'rgba(242, 237, 228, 0.22)',
    color = '#f2ede4',
    fontSize = 10,
    padX = 5,
    padY = 2.5,
    align = 'center',
  } = opts;

  ctx.save();
  ctx.font = `500 ${fontSize}px ${MONO_FONT_FAMILY}`;
  const metrics = ctx.measureText(text);
  const w = metrics.width + padX * 2;
  const h = fontSize + padY * 2;

  let left = x - w / 2;
  if (align === 'left') left = x;
  else if (align === 'right') left = x - w;
  const top = y - h / 2;
  const r = Math.min(4, h / 2);

  ctx.beginPath();
  ctx.moveTo(left + r, top);
  ctx.lineTo(left + w - r, top);
  ctx.quadraticCurveTo(left + w, top, left + w, top + r);
  ctx.lineTo(left + w, top + h - r);
  ctx.quadraticCurveTo(left + w, top + h, left + w - r, top + h);
  ctx.lineTo(left + r, top + h);
  ctx.quadraticCurveTo(left, top + h, left, top + h - r);
  ctx.lineTo(left, top + r);
  ctx.quadraticCurveTo(left, top, left + r, top);
  ctx.closePath();

  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + padX, top + h / 2 + 0.5);
  ctx.restore();
}
