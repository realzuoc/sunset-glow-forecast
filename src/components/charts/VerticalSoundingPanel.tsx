import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Activity, Thermometer } from 'lucide-react';
import type {
  AerosolBand,
  AerosolVerticalPoint,
  EventForecast,
  Locale,
  PressureSample,
} from '../../engine/types';
import {
  MONO_FONT_FAMILY,
  SANS_FONT_FAMILY,
  clamp,
  drawCanvasPill,
  finiteOr,
  getAodGradeMeta,
  interpolate1D,
  useContainerSize,
} from './chartUtils';
import './charts.css';

export interface VerticalSoundingPanelProps {
  event: EventForecast;
  locale: Locale;
}

interface SoundingHover {
  px: number;
  py: number;
  sample: PressureSample;
}

interface AerosolHover {
  px: number;
  py: number;
  altKm: number;
  extinctionKm: number;
  cumulativeAodUp: number;
}

const SOUNDING_MAX_KM = 15;
const AEROSOL_MAX_KM = 6;
const BETA_CUTOFF = 0.02;

const BAND_COLORS = [
  'var(--accent-vermilion)',
  'var(--accent-amber)',
  'var(--accent-ochre)',
  'var(--accent-cyan)',
] as const;

function drawWindArrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  fromDeg: number,
  speedMs: number,
): void {
  // Meteorological wind direction is "from"; arrow points toward flow direction (+180°)
  const flowRad = (((fromDeg + 180) % 360) * Math.PI) / 180;
  const len = clamp(5 + speedMs * 0.14, 5.5, 9.5);
  const dx = Math.sin(flowRad);
  const dy = -Math.cos(flowRad);

  const x1 = cx - dx * len * 0.55;
  const y1 = cy - dy * len * 0.55;
  const x2 = cx + dx * len * 0.55;
  const y2 = cy + dy * len * 0.55;

  ctx.save();
  ctx.strokeStyle = speedMs >= 20 ? '#f7b045' : '#9aa6b8';
  ctx.fillStyle = speedMs >= 20 ? '#f7b045' : '#9aa6b8';
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Arrowhead
  const headLen = 3.6;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - Math.PI / 6),
    y2 - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + Math.PI / 6),
    y2 - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function VerticalSoundingPanel({
  event,
  locale,
}: VerticalSoundingPanelProps) {
  const isZh = locale === 'zh';

  // --- Left Chart: Local Atmospheric Sounding ---
  const soundingStageRef = useRef<HTMLDivElement | null>(null);
  const soundingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const soundingSize = useContainerSize(soundingStageRef, 520, 368);
  const [soundingHover, setSoundingHover] = useState<SoundingHover | null>(null);

  const localColumn = useMemo(() => {
    if (event.columns.length === 0) return null;
    const exact = event.columns.find((c) => Math.abs(c.distanceKm) < 1e-3);
    if (exact) return exact;
    return event.columns.reduce((best, cur) =>
      Math.abs(cur.distanceKm) < Math.abs(best.distanceKm) ? cur : best,
    );
  }, [event.columns]);

  const sortedLevels = useMemo<PressureSample[]>(() => {
    if (!localColumn || localColumn.levels.length === 0) return [];
    return [...localColumn.levels]
      .filter((l) => Number.isFinite(l.altitudeKm) && Number.isFinite(l.tempC))
      .sort((a, b) => a.altitudeKm - b.altitudeKm);
  }, [localColumn]);

  const tempBounds = useMemo(() => {
    let minT = -65;
    let maxT = 25;
    for (const lv of sortedLevels) {
      if (Number.isFinite(lv.dewPointC)) minT = Math.min(minT, lv.dewPointC - 5);
      if (Number.isFinite(lv.tempC)) {
        minT = Math.min(minT, lv.tempC - 5);
        maxT = Math.max(maxT, lv.tempC + 6);
      }
    }
    const lo = Math.floor(minT / 10) * 10;
    const hi = Math.ceil(maxT / 10) * 10;
    return { min: clamp(lo, -90, -40), max: clamp(hi, 10, 50) };
  }, [sortedLevels]);

  const sPadLeft = 42;
  const sPadRight = 68; // Dedicated wind arrow + speed column
  const sPadTop = 24;
  const sPadBottom = 38;
  const sPlotW = Math.max(1, soundingSize.width - sPadLeft - sPadRight);
  const sPlotH = Math.max(1, soundingSize.height - sPadTop - sPadBottom);

  useEffect(() => {
    const canvas = soundingCanvasRef.current;
    if (!canvas || soundingSize.width < 20 || soundingSize.height < 20) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.round(soundingSize.width * dpr);
    const targetH = Math.round(soundingSize.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const W = soundingSize.width;
    const H = soundingSize.height;
    const tSpan = Math.max(10, tempBounds.max - tempBounds.min);

    const xToPx = (tempC: number) =>
      sPadLeft + ((tempC - tempBounds.min) / tSpan) * sPlotW;
    const yToPx = (altKm: number) =>
      sPadTop + (1 - clamp(altKm, 0, SOUNDING_MAX_KM) / SOUNDING_MAX_KM) * sPlotH;

    // 1. Background
    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(18, 23, 32, 0.68)';
    ctx.fillRect(sPadLeft, sPadTop, sPlotW, sPlotH);

    // 2. Clipped plot layers
    ctx.save();
    ctx.beginPath();
    ctx.rect(sPadLeft, sPadTop, sPlotW, sPlotH);
    ctx.clip();

    // 2a. Dendritic Growth Zone (-18°C to -12°C) shaded highlight for Sun Pillars!
    const dgzLeft = xToPx(-18);
    const dgzRight = xToPx(-12);
    ctx.fillStyle = 'rgba(154, 212, 255, 0.09)';
    ctx.fillRect(dgzLeft, sPadTop, dgzRight - dgzLeft, sPlotH);

    ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = 'rgba(154, 212, 255, 0.78)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(isZh ? '冰晶区' : 'DGZ', (dgzLeft + dgzRight) * 0.5, sPadTop + 5);

    // 2b. Gridlines (Altitude every 3 km & Temp every 20°C)
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.07)';
    ctx.lineWidth = 1;
    for (let a = 3; a <= 12; a += 3) {
      const gy = Math.round(yToPx(a)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(sPadLeft, gy);
      ctx.lineTo(sPadLeft + sPlotW, gy);
      ctx.stroke();
    }
    for (
      let t = Math.ceil(tempBounds.min / 20) * 20;
      t <= tempBounds.max;
      t += 20
    ) {
      const gx = Math.round(xToPx(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, sPadTop);
      ctx.lineTo(gx, sPadTop + sPlotH);
      ctx.stroke();
    }

    // 2c. Key temperature reference lines: 0°C, -20°C (Ice Nuclei), -38°C (Cirrus)
    const refTemps = [
      { t: 0, label: '0°C', color: 'rgba(242, 237, 228, 0.28)', dash: [2, 3] },
      { t: -20, label: '-20°C', color: 'rgba(154, 212, 255, 0.62)', dash: [5, 4] },
      { t: -38, label: '-38°C', color: 'rgba(196, 226, 255, 0.58)', dash: [2, 3] },
    ];
    for (const ref of refTemps) {
      if (ref.t < tempBounds.min || ref.t > tempBounds.max) continue;
      const rx = Math.round(xToPx(ref.t)) + 0.5;
      ctx.save();
      ctx.strokeStyle = ref.color;
      ctx.lineWidth = ref.t === 0 ? 1 : 1.3;
      ctx.setLineDash(ref.dash);
      ctx.beginPath();
      ctx.moveTo(rx, sPadTop);
      ctx.lineTo(rx, sPadTop + sPlotH);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
      ctx.fillStyle = ref.color.replace(/0\.\d+\)$/, '0.92)');
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(ref.label, rx + 3, sPadTop + sPlotH - 4);
      ctx.restore();
    }

    if (sortedLevels.length >= 2) {
      // 2d. Semi-transparent horizontal cloud-cover bars at each pressure level
      for (let i = 0; i < sortedLevels.length; i++) {
        const lv = sortedLevels[i];
        const cover = clamp(finiteOr(lv.cloudCover, 0), 0, 100);
        if (cover <= 1) continue;
        const cy = yToPx(lv.altitudeKm);
        const prevAlt = i > 0 ? sortedLevels[i - 1].altitudeKm : Math.max(0, lv.altitudeKm - 0.5);
        const nextAlt =
          i < sortedLevels.length - 1
            ? sortedLevels[i + 1].altitudeKm
            : Math.min(SOUNDING_MAX_KM, lv.altitudeKm + 0.9);
        const bandPx = clamp(
          Math.abs(yToPx(nextAlt) - yToPx(prevAlt)) * 0.42,
          5,
          16,
        );
        const barW = (cover / 100) * sPlotW;
        const barGrad = ctx.createLinearGradient(sPadLeft, 0, sPadLeft + barW, 0);
        barGrad.addColorStop(0, 'rgba(130, 198, 238, 0.24)');
        barGrad.addColorStop(1, 'rgba(130, 198, 238, 0.08)');
        ctx.fillStyle = barGrad;
        ctx.fillRect(sPadLeft, cy - bandPx / 2, barW, bandPx);

        // Crisp subtle cap on right edge of cloud bar
        ctx.fillStyle = 'rgba(176, 224, 250, 0.36)';
        ctx.fillRect(sPadLeft + barW - 1.5, cy - bandPx / 2, 1.5, bandPx);
      }

      // 2e. Moist-saturation shaded region where T - Td <= 3°C
      const alts = sortedLevels.map((l) => l.altitudeKm);
      const temps = sortedLevels.map((l) => l.tempC);
      const dews = sortedLevels.map((l) => l.dewPointC);
      const minAlt = alts[0];
      const maxAlt = Math.min(SOUNDING_MAX_KM, alts[alts.length - 1]);
      const samples = 110;

      let runStart: number | null = null;
      const moistRuns: Array<{ alts: number[]; ts: number[]; tds: number[] }> = [];
      let curRun: { alts: number[]; ts: number[]; tds: number[] } | null = null;

      for (let s = 0; s <= samples; s++) {
        const a = minAlt + (s / samples) * (maxAlt - minAlt);
        const tVal = interpolate1D(alts, temps, a);
        const tdVal = interpolate1D(alts, dews, a);
        const isMoist = tVal - tdVal <= 3.0;
        if (isMoist) {
          if (runStart === null) {
            runStart = s;
            curRun = { alts: [], ts: [], tds: [] };
            moistRuns.push(curRun);
          }
          curRun?.alts.push(a);
          curRun?.ts.push(tVal);
          curRun?.tds.push(tdVal);
        } else {
          runStart = null;
          curRun = null;
        }
      }

      ctx.save();
      ctx.fillStyle = 'rgba(69, 178, 217, 0.26)';
      for (const run of moistRuns) {
        if (run.alts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(xToPx(run.ts[0]), yToPx(run.alts[0]));
        for (let i = 1; i < run.alts.length; i++) {
          ctx.lineTo(xToPx(run.ts[i]), yToPx(run.alts[i]));
        }
        for (let i = run.alts.length - 1; i >= 0; i--) {
          ctx.lineTo(xToPx(run.tds[i]), yToPx(run.alts[i]));
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // 2f. Dew Point Td(h) dashed cyan curve
      ctx.save();
      ctx.strokeStyle = '#45b2d9';
      ctx.lineWidth = 1.9;
      ctx.setLineDash([5, 4]);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      sortedLevels.forEach((lv, i) => {
        const px = xToPx(lv.dewPointC);
        const py = yToPx(lv.altitudeKm);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();

      // 2g. Air Temperature T(h) solid warm coral/amber curve
      ctx.save();
      ctx.strokeStyle = '#f08346';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      sortedLevels.forEach((lv, i) => {
        const px = xToPx(lv.tempC);
        const py = yToPx(lv.altitudeKm);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();

      // Level nodes & subtle pressure ticks on inner right edge
      for (const lv of sortedLevels) {
        const py = yToPx(lv.altitudeKm);
        const isHovered =
          soundingHover && soundingHover.sample.pressureHpa === lv.pressureHpa;

        ctx.beginPath();
        ctx.arc(xToPx(lv.tempC), py, isHovered ? 4 : 2.3, 0, Math.PI * 2);
        ctx.fillStyle = '#f08346';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(xToPx(lv.dewPointC), py, isHovered ? 3.5 : 2, 0, Math.PI * 2);
        ctx.fillStyle = '#45b2d9';
        ctx.fill();
      }

      // Hover horizontal guide bar
      if (soundingHover) {
        const hy = Math.round(yToPx(soundingHover.sample.altitudeKm)) + 0.5;
        ctx.save();
        ctx.strokeStyle = 'rgba(242, 237, 228, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(sPadLeft, hy);
        ctx.lineTo(sPadLeft + sPlotW, hy);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore(); // End plot clip

    // 3. Plot frame
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sPadLeft + 0.5, sPadTop + 0.5, sPlotW - 1, sPlotH - 1);

    // 4. Left Y-axis: Altitude (0..15 km)
    ctx.save();
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#9aa6b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let a = 0; a <= SOUNDING_MAX_KM; a += 3) {
      const py = yToPx(a);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(sPadLeft - 4, py);
      ctx.lineTo(sPadLeft, py);
      ctx.stroke();
      ctx.fillText(`${a}`, sPadLeft - 7, py);
    }
    ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#6e7a8d';
    ctx.fillText('km', sPadLeft - 7, sPadTop - 10);

    // 5. Bottom X-axis: Temperature (°C)
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (
      let t = Math.ceil(tempBounds.min / 20) * 20;
      t <= tempBounds.max;
      t += 20
    ) {
      const px = xToPx(t);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(px, sPadTop + sPlotH);
      ctx.lineTo(px, sPadTop + sPlotH + 4);
      ctx.stroke();
      ctx.fillStyle = '#9aa6b8';
      ctx.fillText(`${t}°`, px, sPadTop + sPlotH + 7);
    }
    ctx.font = `500 9.5px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#7c889b';
    ctx.fillText(
      isZh ? '温度 / 露点 (°C)' : 'Temperature / Dew Point (°C)',
      sPadLeft + sPlotW / 2,
      sPadTop + sPlotH + 22,
    );

    // 6. Right margin wind arrows + speed (m/s) + pressure header
    ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#6e7a8d';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isZh ? '风速 m/s' : 'Wind m/s', sPadLeft + sPlotW + sPadRight / 2, sPadTop - 10);

    let lastDrawnY = Infinity;
    // Draw top-to-bottom so high-altitude jet levels always appear cleanly
    for (let i = sortedLevels.length - 1; i >= 0; i--) {
      const lv = sortedLevels[i];
      const py = yToPx(lv.altitudeKm);
      if (Math.abs(py - lastDrawnY) < 13) continue;
      lastDrawnY = py;

      const arrowX = sPadLeft + sPlotW + 15;
      drawWindArrow(
        ctx,
        arrowX,
        py,
        finiteOr(lv.windDirDeg, 0),
        finiteOr(lv.windSpeedMs, 0),
      );

      ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
      ctx.fillStyle = lv.windSpeedMs >= 20 ? '#f7b045' : '#9aa6b8';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `${Math.round(finiteOr(lv.windSpeedMs, 0))}`,
        sPadLeft + sPlotW + sPadRight - 6,
        py,
      );

      // Subtle pressure hPa tick label inside right edge of plot
      if (
        lv.pressureHpa === 850 ||
        lv.pressureHpa === 700 ||
        lv.pressureHpa === 500 ||
        lv.pressureHpa === 300 ||
        lv.pressureHpa === 200 ||
        lv.pressureHpa === 150
      ) {
        ctx.font = `500 8.5px ${MONO_FONT_FAMILY}`;
        ctx.fillStyle = 'rgba(154, 166, 184, 0.55)';
        ctx.textAlign = 'right';
        ctx.fillText(`${lv.pressureHpa}`, sPadLeft + sPlotW - 4, py - 1);
      }
    }
    ctx.restore();

    ctx.restore();
  }, [
    soundingSize,
    sPadLeft,
    sPadRight,
    sPadTop,
    sPadBottom,
    sPlotW,
    sPlotH,
    sortedLevels,
    tempBounds,
    soundingHover,
    isZh,
  ]);

  const handleSoundingPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = soundingStageRef.current;
    if (!el || sortedLevels.length === 0) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (py < sPadTop || py > sPadTop + sPlotH || px < sPadLeft || px > sPadLeft + sPlotW + sPadRight) {
      setSoundingHover(null);
      return;
    }

    const altKm = clamp((1 - (py - sPadTop) / sPlotH) * SOUNDING_MAX_KM, 0, SOUNDING_MAX_KM);
    let nearest = sortedLevels[0];
    let bestD = Math.abs(nearest.altitudeKm - altKm);
    for (const lv of sortedLevels) {
      const d = Math.abs(lv.altitudeKm - altKm);
      if (d < bestD) {
        bestD = d;
        nearest = lv;
      }
    }
    setSoundingHover({ px, py, sample: nearest });
  };

  // --- Right Chart: Local 550nm Aerosol Extinction Profile ---
  const aerosolStageRef = useRef<HTMLDivElement | null>(null);
  const aerosolCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const aerosolSize = useContainerSize(aerosolStageRef, 360, 312);
  const [aerosolHover, setAerosolHover] = useState<AerosolHover | null>(null);

  const aerosolCurve = useMemo<AerosolVerticalPoint[]>(() => {
    return [...event.aerosol.verticalCurve]
      .filter((p) => Number.isFinite(p.altitudeKm) && Number.isFinite(p.extinctionKm))
      .sort((a, b) => a.altitudeKm - b.altitudeKm);
  }, [event.aerosol.verticalCurve]);

  const maxBeta = useMemo(() => {
    let peak = 0.06;
    for (const pt of aerosolCurve) {
      if (pt.altitudeKm <= AEROSOL_MAX_KM + 0.5) {
        peak = Math.max(peak, pt.extinctionKm);
      }
    }
    const padded = peak * 1.18;
    // Nice clean axis ceiling
    if (padded <= 0.08) return 0.08;
    if (padded <= 0.12) return 0.12;
    if (padded <= 0.2) return 0.2;
    if (padded <= 0.4) return 0.4;
    if (padded <= 0.8) return 0.8;
    return Math.ceil(padded * 5) / 5;
  }, [aerosolCurve]);

  const aPadLeft = 40;
  const aPadRight = 18;
  const aPadTop = 22;
  const aPadBottom = 38;
  const aPlotW = Math.max(1, aerosolSize.width - aPadLeft - aPadRight);
  const aPlotH = Math.max(1, aerosolSize.height - aPadTop - aPadBottom);

  useEffect(() => {
    const canvas = aerosolCanvasRef.current;
    if (!canvas || aerosolSize.width < 20 || aerosolSize.height < 20) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.round(aerosolSize.width * dpr);
    const targetH = Math.round(aerosolSize.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const W = aerosolSize.width;
    const H = aerosolSize.height;

    const xToPx = (beta: number) => aPadLeft + (beta / maxBeta) * aPlotW;
    const yToPx = (altKm: number) =>
      aPadTop + (1 - altKm / AEROSOL_MAX_KM) * aPlotH;

    // 1. Background
    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(18, 23, 32, 0.68)';
    ctx.fillRect(aPadLeft, aPadTop, aPlotW, aPlotH);

    // 2. Clipped plot content
    ctx.save();
    ctx.beginPath();
    ctx.rect(aPadLeft, aPadTop, aPlotW, aPlotH);
    ctx.clip();

    // Subtle horizontal grid (every 1 km)
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.07)';
    ctx.lineWidth = 1;
    for (let a = 1; a <= 5; a += 1) {
      const gy = Math.round(yToPx(a)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(aPadLeft, gy);
      ctx.lineTo(aPadLeft + aPlotW, gy);
      ctx.stroke();
    }

    // Extinction curve & shaded amber/ochre area underneath
    if (aerosolCurve.length >= 2) {
      const clippedCurve = aerosolCurve.filter((p) => p.altitudeKm <= AEROSOL_MAX_KM + 0.5);
      const pts = clippedCurve.length >= 2 ? clippedCurve : aerosolCurve;

      const areaGrad = ctx.createLinearGradient(aPadLeft, 0, aPadLeft + aPlotW, 0);
      areaGrad.addColorStop(0, 'rgba(186, 146, 79, 0.14)');
      areaGrad.addColorStop(0.5, 'rgba(247, 176, 69, 0.34)');
      areaGrad.addColorStop(1, 'rgba(238, 92, 58, 0.45)');

      ctx.beginPath();
      ctx.moveTo(xToPx(0), yToPx(pts[0].altitudeKm));
      for (const p of pts) {
        ctx.lineTo(xToPx(p.extinctionKm), yToPx(p.altitudeKm));
      }
      ctx.lineTo(xToPx(0), yToPx(pts[pts.length - 1].altitudeKm));
      ctx.closePath();
      ctx.fillStyle = areaGrad;
      ctx.fill();

      // Luminous amber stroke
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const px = xToPx(p.extinctionKm);
        const py = yToPx(p.altitudeKm);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = '#f5a942';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    // Bold vertical dashed threshold at beta_x = 0.02 km^-1
    const bx = Math.round(xToPx(BETA_CUTOFF)) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(238, 92, 58, 0.92)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(bx, aPadTop);
    ctx.lineTo(bx, aPadTop + aPlotH);
    ctx.stroke();
    ctx.restore();

    drawCanvasPill(
      ctx,
      clamp(bx + 6, aPadLeft + 8, aPadLeft + aPlotW - 80),
      aPadTop + 14,
      'β_x = 0.02 km⁻¹',
      {
        bg: 'rgba(22, 13, 13, 0.88)',
        border: 'rgba(238, 92, 58, 0.65)',
        color: '#ff8a6b',
        fontSize: 9,
        padX: 5,
        padY: 2,
        align: 'left',
      },
    );

    // Horizontal callout marker at h_x = equivalentSurfaceHeightKm
    const rawHxKm = Math.max(0, finiteOr(event.aerosol.equivalentSurfaceHeightKm, 0));
    const hxKm = clamp(rawHxKm, 0, AEROSOL_MAX_KM);
    const hy = Math.round(yToPx(hxKm)) + 0.5;

    ctx.save();
    ctx.strokeStyle = 'rgba(247, 176, 69, 0.86)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(aPadLeft, hy);
    ctx.lineTo(aPadLeft + aPlotW, hy);
    ctx.stroke();
    ctx.restore();

    // Intersection marker at (0.02, h_x)
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, hy, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(238, 92, 58, 0.28)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(bx, hy, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = '#ee5c3a';
    ctx.fill();
    ctx.strokeStyle = '#f2ede4';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();

    const hxLabel = isZh
      ? `h_x=${rawHxKm.toFixed(2)}km 光学地平`
      : `h_x=${rawHxKm.toFixed(2)}km Opt. Horizon`;
    drawCanvasPill(
      ctx,
      aPadLeft + aPlotW - 6,
      hy - 13 > aPadTop + 28 ? hy - 13 : hy + 14,
      hxLabel,
      {
        bg: 'rgba(13, 17, 24, 0.9)',
        border: 'rgba(247, 176, 69, 0.6)',
        color: '#f7b045',
        fontSize: 9,
        padX: 5,
        padY: 2,
        align: 'right',
      },
    );

    // Hover crosshair
    if (aerosolHover) {
      const hPy = yToPx(aerosolHover.altKm);
      const hPx = xToPx(aerosolHover.extinctionKm);
      ctx.save();
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(aPadLeft, hPy);
      ctx.lineTo(aPadLeft + aPlotW, hPy);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hPx, hPy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#f7b045';
      ctx.fill();
      ctx.strokeStyle = '#0d1118';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // End plot clip

    // 3. Plot frame
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(aPadLeft + 0.5, aPadTop + 0.5, aPlotW - 1, aPlotH - 1);

    // 4. Left Y-axis: 0..6 km AGL
    ctx.save();
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#9aa6b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let a = 0; a <= AEROSOL_MAX_KM; a += 1) {
      const py = yToPx(a);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(aPadLeft - 4, py);
      ctx.lineTo(aPadLeft, py);
      ctx.stroke();
      ctx.fillText(`${a}`, aPadLeft - 7, py);
    }
    ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#6e7a8d';
    ctx.fillText('km', aPadLeft - 7, aPadTop - 10);

    // 5. Bottom X-axis: β(h) km^-1
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xTicks = 4;
    for (let i = 0; i <= xTicks; i++) {
      const val = (maxBeta * i) / xTicks;
      const px = xToPx(val);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(px, aPadTop + aPlotH);
      ctx.lineTo(px, aPadTop + aPlotH + 4);
      ctx.stroke();
      ctx.fillStyle = '#9aa6b8';
      ctx.fillText(val === 0 ? '0' : val.toFixed(2), px, aPadTop + aPlotH + 7);
    }
    ctx.font = `500 9.5px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#7c889b';
    ctx.fillText(
      isZh ? '550nm 消光系数 β (km⁻¹)' : '550nm Extinction β (km⁻¹)',
      aPadLeft + aPlotW / 2,
      aPadTop + aPlotH + 22,
    );
    ctx.restore();

    ctx.restore();
  }, [
    aerosolSize,
    aPadLeft,
    aPadRight,
    aPadTop,
    aPadBottom,
    aPlotW,
    aPlotH,
    aerosolCurve,
    maxBeta,
    event.aerosol.equivalentSurfaceHeightKm,
    aerosolHover,
    isZh,
  ]);

  const handleAerosolPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = aerosolStageRef.current;
    if (!el || aerosolCurve.length < 2) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (
      px < aPadLeft ||
      px > aPadLeft + aPlotW ||
      py < aPadTop ||
      py > aPadTop + aPlotH
    ) {
      setAerosolHover(null);
      return;
    }

    const altKm = clamp((1 - (py - aPadTop) / aPlotH) * AEROSOL_MAX_KM, 0, AEROSOL_MAX_KM);
    const alts = aerosolCurve.map((p) => p.altitudeKm);
    const betas = aerosolCurve.map((p) => p.extinctionKm);
    const cumAods = aerosolCurve.map((p) => p.cumulativeAodUp);

    setAerosolHover({
      px,
      py,
      altKm,
      extinctionKm: Math.max(0, interpolate1D(alts, betas, altKm)),
      cumulativeAodUp: Math.max(0, interpolate1D(alts, cumAods, altKm)),
    });
  };

  const aodGrade = getAodGradeMeta(event.aerosol.localAod550, locale);

  const bands: AerosolBand[] = useMemo(() => {
    if (event.aerosol.bandAod.length > 0) return event.aerosol.bandAod;
    return [
      { minKm: 0, maxKm: 0.5, aod: 0 },
      { minKm: 0.5, maxKm: 1.5, aod: 0 },
      { minKm: 1.5, maxKm: 3.0, aod: 0 },
      { minKm: 3.0, maxKm: 6.0, aod: 0 },
    ];
  }, [event.aerosol.bandAod]);

  const bandTotal = useMemo(() => {
    const sum = bands.reduce((acc, b) => acc + Math.max(0, finiteOr(b.aod, 0)), 0);
    return sum > 1e-6 ? sum : Math.max(1e-6, finiteOr(event.aerosol.localAod550, 0));
  }, [bands, event.aerosol.localAod550]);

  return (
    <div className="rs-vertical-grid">
      {/* LEFT CARD: Local Atmospheric Sounding */}
      <section
        className="rs-chart-card"
        aria-label={isZh ? '本地大气探空廓线' : 'Local Atmospheric Sounding'}
      >
        <header className="rs-chart-header">
          <div className="rs-chart-title-group">
            <div className="rs-chart-title-row">
              <Thermometer size={15} color="var(--accent-vermilion)" aria-hidden="true" />
              <h3 className="rs-chart-title">
                {isZh ? '本地大气探空廓线' : 'Local Atmospheric Sounding'}
              </h3>
              <span className="rs-chart-eyebrow">0–15 km · 1000–150 hPa</span>
            </div>
            <div className="rs-chart-subtitle">
              <span>
                {isZh
                  ? '气温 T / 露点 Td · 蓝色阴影为 T−Td≤3°C 饱和云层'
                  : 'Temp T / Dew Point Td · Shaded saturation T−Td ≤ 3°C'}
              </span>
            </div>
          </div>
        </header>

        <div
          ref={soundingStageRef}
          className="rs-canvas-stage rs-canvas-stage--sounding"
          onPointerMove={handleSoundingPointerMove}
          onPointerLeave={() => setSoundingHover(null)}
        >
          {sortedLevels.length >= 2 ? (
            <canvas ref={soundingCanvasRef} className="rs-canvas-el" />
          ) : (
            <div className="rs-empty-state">
              {isZh ? '暂无探空廓线数据' : 'Vertical sounding profile unavailable'}
            </div>
          )}

          {soundingHover && (
            <div
              className="rs-tooltip"
              style={{
                left: `${Math.round(
                  soundingHover.px + 14 + 204 < soundingSize.width - 8
                    ? soundingHover.px + 14
                    : Math.max(8, soundingHover.px - 216),
                )}px`,
                top: `${Math.round(
                  clamp(soundingHover.py - 68, 8, Math.max(8, soundingSize.height - 160)),
                )}px`,
              }}
            >
              <div className="rs-tooltip-head">
                <span>{soundingHover.sample.pressureHpa} hPa</span>
                <span>{soundingHover.sample.altitudeKm.toFixed(2)} km</span>
              </div>
              <div className="rs-tooltip-grid">
                <span className="rs-tooltip-k">{isZh ? '气温 T' : 'Temp T'}</span>
                <span className="rs-tooltip-v" style={{ color: '#f08346' }}>
                  {soundingHover.sample.tempC.toFixed(1)}°C
                </span>

                <span className="rs-tooltip-k">{isZh ? '露点 Td' : 'Dew Point Td'}</span>
                <span className="rs-tooltip-v" style={{ color: '#45b2d9' }}>
                  {soundingHover.sample.dewPointC.toFixed(1)}°C
                </span>

                <span className="rs-tooltip-k">{isZh ? '温度露点差' : 'Spread (T−Td)'}</span>
                <span className="rs-tooltip-v">
                  {(soundingHover.sample.tempC - soundingHover.sample.dewPointC).toFixed(1)}°C
                </span>

                <span className="rs-tooltip-k">{isZh ? '湿度 / 云量' : 'RH / Cloud'}</span>
                <span className="rs-tooltip-v">
                  {Math.round(soundingHover.sample.rh)}% /{' '}
                  {Math.round(soundingHover.sample.cloudCover)}%
                </span>

                <span className="rs-tooltip-k">{isZh ? '高空风' : 'Wind'}</span>
                <span className="rs-tooltip-v">
                  {soundingHover.sample.windSpeedMs.toFixed(1)} m/s ·{' '}
                  {Math.round(soundingHover.sample.windDirDeg)}°
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="rs-legend-bar">
          <div className="rs-legend-items">
            <span className="rs-legend-item">
              <span className="rs-legend-line" style={{ borderColor: '#f08346' }} />
              T(h)
            </span>
            <span className="rs-legend-item">
              <span
                className="rs-legend-line rs-legend-line--dashed"
                style={{ borderColor: '#45b2d9' }}
              />
              Td(h)
            </span>
            <span className="rs-legend-item">
              <span
                className="rs-color-chip"
                style={{ background: 'rgba(154, 212, 255, 0.25)', width: 10, height: 10 }}
              />
              {isZh ? 'DGZ 日柱区 (−12..−18°C)' : 'DGZ Sun Pillars (−12..−18°C)'}
            </span>
          </div>
          <span className="rs-mono" style={{ color: 'var(--text-muted)' }}>
            {isZh ? '云属' : 'Genus'}:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>
              {event.clouds.primaryGenus}
            </strong>
          </span>
        </div>
      </section>

      {/* RIGHT CARD: Local 550nm Aerosol Extinction Profile */}
      <section
        className="rs-chart-card"
        aria-label={isZh ? '本地550nm气溶胶消光垂直分布' : 'Local 550nm Aerosol Extinction Profile'}
      >
        <header className="rs-chart-header">
          <div className="rs-chart-title-group">
            <div className="rs-chart-title-row">
              <Activity size={15} color="var(--accent-amber)" aria-hidden="true" />
              <h3 className="rs-chart-title">
                {isZh ? '本地 550nm 气溶胶消光分布' : '550nm Aerosol Extinction Profile'}
              </h3>
              <span className="rs-chart-eyebrow">0–6 km AGL</span>
            </div>
            <div className="rs-chart-subtitle">
              <span>
                {isZh
                  ? 'β_x = 0.02 km⁻¹ 阈值定义光学等效地平高度 h_x'
                  : 'β_x = 0.02 km⁻¹ cutoff defines Optical Horizon h_x'}
              </span>
            </div>
          </div>
          <span
            className="rs-aod-pill"
            style={{ color: aodGrade.color, background: aodGrade.bg }}
          >
            AOD {finiteOr(event.aerosol.localAod550, 0).toFixed(2)} · {aodGrade.label}
          </span>
        </header>

        <div className="rs-aerosol-body">
          <div
            ref={aerosolStageRef}
            className="rs-canvas-stage rs-canvas-stage--aerosol"
            onPointerMove={handleAerosolPointerMove}
            onPointerLeave={() => setAerosolHover(null)}
          >
            {aerosolCurve.length >= 2 ? (
              <canvas ref={aerosolCanvasRef} className="rs-canvas-el" />
            ) : (
              <div className="rs-empty-state">
                {isZh ? '暂无气溶胶廓线数据' : 'Aerosol extinction profile unavailable'}
              </div>
            )}

            {aerosolHover && (
              <div
                className="rs-tooltip"
                style={{
                  left: `${Math.round(
                    aerosolHover.px + 12 + 190 < aerosolSize.width - 8
                      ? aerosolHover.px + 12
                      : Math.max(8, aerosolHover.px - 202),
                  )}px`,
                  top: `${Math.round(
                    clamp(aerosolHover.py - 46, 8, Math.max(8, aerosolSize.height - 110)),
                  )}px`,
                }}
              >
                <div className="rs-tooltip-head">
                  <span>{aerosolHover.altKm.toFixed(2)} km AGL</span>
                  <span style={{ color: 'var(--accent-amber)' }}>550 nm</span>
                </div>
                <div className="rs-tooltip-grid">
                  <span className="rs-tooltip-k">{isZh ? '消光系数 β(h)' : 'Extinction β(h)'}</span>
                  <span
                    className="rs-tooltip-v"
                    style={{
                      color:
                        aerosolHover.extinctionKm >= BETA_CUTOFF
                          ? 'var(--accent-vermilion)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {aerosolHover.extinctionKm.toFixed(3)} km⁻¹
                  </span>

                  <span className="rs-tooltip-k">{isZh ? '向上累计 AOD↑' : 'Cumul. AOD↑'}</span>
                  <span className="rs-tooltip-v">
                    {aerosolHover.cumulativeAodUp.toFixed(3)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Right-side altitude band breakdown & optical metrics */}
          <aside className="rs-aerosol-rail">
            <div className="rs-kpi-pair">
              <div className="rs-kpi-tile">
                <span className="rs-kpi-label">
                  {isZh ? '总 AOD-550' : 'Total AOD-550'}
                </span>
                <span className="rs-kpi-value" style={{ color: aodGrade.color }}>
                  {finiteOr(event.aerosol.localAod550, 0).toFixed(3)}
                </span>
                <span className="rs-kpi-sub">
                  {isZh ? '光路均值' : 'Path'}{' '}
                  {finiteOr(event.aerosol.rayPathMeanAod550, 0).toFixed(2)}
                </span>
              </div>

              <div className="rs-kpi-tile">
                <span className="rs-kpi-label">
                  {isZh ? '标高 h_a' : 'Scale Height h_a'}
                </span>
                <span className="rs-kpi-value">
                  {finiteOr(event.aerosol.scaleHeightKm, 0).toFixed(2)} km
                </span>
                <span className="rs-kpi-sub">
                  β₀ {finiteOr(event.aerosol.surfaceExtinctionKm, 0).toFixed(2)} km⁻¹
                </span>
              </div>
            </div>

            <div className="rs-band-list">
              <p className="rs-band-title">
                {isZh ? '分层 AOD↑ 贡献' : 'Altitude Band AOD↑'}
              </p>
              {bands.map((band, idx) => {
                const val = Math.max(0, finiteOr(band.aod, 0));
                const share = clamp((val / bandTotal) * 100, 0, 100);
                const barColor = BAND_COLORS[idx % BAND_COLORS.length];
                return (
                  <div className="rs-band-row" key={`${band.minKm}-${band.maxKm}`}>
                    <div className="rs-band-meta">
                      <span className="rs-band-alt">
                        {band.minKm.toFixed(1)}–{band.maxKm.toFixed(1)} km
                      </span>
                      <span>
                        <span className="rs-band-val">{val.toFixed(3)}</span>
                        <span className="rs-band-pct">{Math.round(share)}%</span>
                      </span>
                    </div>
                    <div className="rs-band-bar-track">
                      <div
                        className="rs-band-bar-fill"
                        style={{ width: `${share.toFixed(1)}%`, background: barColor }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rs-kpi-pair">
              <div className="rs-kpi-tile">
                <span className="rs-kpi-label">
                  {isZh ? '光学地平 h_x' : 'Opt. Horizon h_x'}
                </span>
                <span className="rs-kpi-value" style={{ color: 'var(--accent-amber)' }}>
                  {finiteOr(event.aerosol.equivalentSurfaceHeightKm, 0).toFixed(2)} km
                </span>
              </div>
              <div className="rs-kpi-tile">
                <span className="rs-kpi-label">
                  {isZh ? '吸湿因子 f(RH)' : 'Hygroscopic f'}
                </span>
                <span className="rs-kpi-value">
                  ×{finiteOr(event.aerosol.hygroscopicFactor, 1).toFixed(2)}
                </span>
              </div>
            </div>
          </aside>
        </div>
      </section>
    </div>
  );
}

export default VerticalSoundingPanel;
