import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { Sparkles } from 'lucide-react';
import type { EventForecast, GlowTimelinePoint, Locale } from '../../engine/types';
import {
  MONO_FONT_FAMILY,
  SANS_FONT_FAMILY,
  clamp,
  drawCanvasPill,
  findClosestTimelinePoint,
  finiteOr,
  formatSignedOffsetMin,
  getBrightnessClassColor,
  getBrightnessClassLabel,
  getVividnessTierLabel,
  hexToRgba,
  useContainerSize,
} from './chartUtils';
import './charts.css';

export interface GlowTimelineChartProps {
  event: EventForecast;
  locale: Locale;
  selectedTwilightMin: number;
  onSelectTwilightMin: (min: number) => void;
}

interface HoverInfo {
  px: number;
  py: number;
  point: GlowTimelinePoint;
}

const VIEWING_TIERS = [
  {
    value: 58,
    en: 'Bright',
    zh: '明亮',
    color: 'rgba(247, 176, 69, 0.5)',
    textColor: 'rgba(247, 176, 69, 0.92)',
  },
  {
    value: 28,
    en: 'Smoldering',
    zh: '闷烧',
    color: 'rgba(238, 92, 58, 0.45)',
    textColor: 'rgba(238, 92, 58, 0.92)',
  },
  {
    value: 10,
    en: 'Faint',
    zh: '微弱',
    color: 'rgba(186, 146, 79, 0.42)',
    textColor: 'rgba(186, 146, 79, 0.9)',
  },
] as const;

/**
 * Draw a smooth monotone-clamped path through sorted (x, y) screen points.
 */
function traceSmoothPath(
  ctx: CanvasRenderingContext2D,
  pts: readonly [number, number][],
  yMinPx: number,
  yMaxPx: number,
): void {
  if (pts.length === 0) return;
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pts.length === 1) return;
  if (pts.length === 2) {
    ctx.lineTo(pts[1][0], pts[1][1]);
    return;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = clamp(p1[1] + (p2[1] - p0[1]) / 6, yMinPx, yMaxPx);
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = clamp(p2[1] - (p3[1] - p1[1]) / 6, yMinPx, yMaxPx);

    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2[0], p2[1]);
  }
}

export function GlowTimelineChart({
  event,
  locale,
  selectedTwilightMin,
  onSelectTwilightMin,
}: GlowTimelineChartProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDraggingRef = useRef(false);

  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null);
  const stageSize = useContainerSize(stageRef, 760, 276);
  const isZh = locale === 'zh';

  const timeline = useMemo(
    () => [...event.timeline].sort((a, b) => a.twilightMin - b.twilightMin),
    [event.timeline],
  );
  const hasTimeline = timeline.length >= 2;
  const minT = hasTimeline ? timeline[0].twilightMin : -5;
  const maxT = hasTimeline ? timeline[timeline.length - 1].twilightMin : 35;
  const spanT = Math.max(1, maxT - minT);

  const isCompact = stageSize.width < 520;
  const padLeft = isCompact ? 42 : 54;
  const padRight = isCompact ? 16 : 24;
  const stripTop = 14;
  const stripH = 28;
  const plotTop = stripTop + stripH + 18;
  const padBottom = 42;
  const plotW = Math.max(1, stageSize.width - padLeft - padRight);
  const plotH = Math.max(1, stageSize.height - plotTop - padBottom);

  const activePoint = useMemo(
    () => findClosestTimelinePoint(timeline, selectedTwilightMin),
    [timeline, selectedTwilightMin],
  );

  const peakPoint = useMemo(() => {
    if (event.peakPoint && Number.isFinite(event.peakPoint.twilightMin)) {
      return event.peakPoint;
    }
    if (!hasTimeline) return null;
    let best = timeline[0];
    for (const pt of timeline) {
      if (pt.attenuatedLuminance > best.attenuatedLuminance) best = pt;
    }
    return best;
  }, [event.peakPoint, hasTimeline, timeline]);

  const mapClientXToMin = useCallback(
    (clientX: number): { px: number; twilightMin: number; point: GlowTimelinePoint | null } => {
      const el = stageRef.current;
      if (!el || !hasTimeline) {
        return { px: padLeft, twilightMin: selectedTwilightMin, point: null };
      }
      const rect = el.getBoundingClientRect();
      const px = clamp(clientX - rect.left, padLeft, padLeft + plotW);
      const frac = (px - padLeft) / plotW;
      const rawMin = minT + frac * spanT;
      const closest = findClosestTimelinePoint(timeline, rawMin);
      return {
        px,
        twilightMin: closest ? closest.twilightMin : Math.round(rawMin),
        point: closest,
      };
    },
    [hasTimeline, padLeft, plotW, minT, spanT, timeline, selectedTwilightMin],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || stageSize.width < 20 || stageSize.height < 20) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.round(stageSize.width * dpr);
    const targetH = Math.round(stageSize.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const W = stageSize.width;
    const H = stageSize.height;

    const xToPx = (tMin: number) => padLeft + ((tMin - minT) / spanT) * plotW;
    const yToPx = (lum: number) => plotTop + (1 - clamp(lum, 0, 100) / 100) * plotH;

    // 1. Background
    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, W, H);

    if (!hasTimeline) {
      ctx.restore();
      return;
    }

    // 2. Top Prominent Simulated sRGB Sky Color Strip (晚霞比色卡)
    const stripGrad = ctx.createLinearGradient(padLeft, 0, padLeft + plotW, 0);
    for (let i = 0; i < timeline.length; i++) {
      const pt = timeline[i];
      const stop = clamp((pt.twilightMin - minT) / spanT, 0, 1);
      stripGrad.addColorStop(stop, pt.hex || '#181c24');
    }

    // Rounded rect clip for color strip
    const r = 6;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(padLeft + r, stripTop);
    ctx.lineTo(padLeft + plotW - r, stripTop);
    ctx.quadraticCurveTo(padLeft + plotW, stripTop, padLeft + plotW, stripTop + r);
    ctx.lineTo(padLeft + plotW, stripTop + stripH - r);
    ctx.quadraticCurveTo(
      padLeft + plotW,
      stripTop + stripH,
      padLeft + plotW - r,
      stripTop + stripH,
    );
    ctx.lineTo(padLeft + r, stripTop + stripH);
    ctx.quadraticCurveTo(padLeft, stripTop + stripH, padLeft, stripTop + stripH - r);
    ctx.lineTo(padLeft, stripTop + r);
    ctx.quadraticCurveTo(padLeft, stripTop, padLeft + r, stripTop);
    ctx.closePath();

    ctx.fillStyle = stripGrad;
    ctx.fill();

    // Subtle sheen highlight along top edge of color strip
    const sheen = ctx.createLinearGradient(0, stripTop, 0, stripTop + stripH);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    sheen.addColorStop(0.35, 'rgba(255, 255, 255, 0)');
    sheen.addColorStop(1, 'rgba(0, 0, 0, 0.18)');
    ctx.fillStyle = sheen;
    ctx.fill();

    ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // Left margin label for color strip
    ctx.save();
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#9aa6b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(isZh ? '比色卡' : 'sRGB', padLeft - 8, stripTop + stripH / 2);
    ctx.restore();

    // 3. Plot area backdrop & horizontal viewing-tier lines
    ctx.fillStyle = 'rgba(18, 23, 32, 0.72)';
    ctx.fillRect(padLeft, plotTop, plotW, plotH);

    // Subtle vertical gridlines every 5 or 10 min
    const stepMin = isCompact ? 10 : 5;
    for (let m = Math.ceil(minT / stepMin) * stepMin; m <= maxT; m += stepMin) {
      const gx = Math.round(xToPx(m)) + 0.5;
      ctx.strokeStyle =
        m === 0 ? 'rgba(247, 176, 69, 0.35)' : 'rgba(242, 237, 228, 0.06)';
      ctx.lineWidth = m === 0 ? 1.2 : 1;
      ctx.setLineDash(m === 0 ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(gx, plotTop);
      ctx.lineTo(gx, plotTop + plotH);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Horizon (0m) tick inside color strip too
    if (minT <= 0 && maxT >= 0) {
      const hx = Math.round(xToPx(0)) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 250, 240, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, stripTop + stripH - 5);
      ctx.lineTo(hx, stripTop + stripH + 2);
      ctx.stroke();
      ctx.restore();
    }

    // Viewing tier reference lines (Bright / Smoldering / Faint)
    for (const tier of VIEWING_TIERS) {
      const ty = Math.round(yToPx(tier.value)) + 0.5;
      ctx.save();
      ctx.strokeStyle = tier.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, ty);
      ctx.lineTo(padLeft + plotW, ty);
      ctx.stroke();

      ctx.font = `500 9.5px ${SANS_FONT_FAMILY}`;
      ctx.fillStyle = tier.textColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(isZh ? tier.zh : tier.en, padLeft + plotW - 6, ty - 2);
      ctx.restore();
    }

    // 4. Curves (clipped to plot rect)
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, plotTop, plotW, plotH);
    ctx.clip();

    const rawPts: [number, number][] = timeline.map((pt) => [
      xToPx(pt.twilightMin),
      yToPx(finiteOr(pt.rawLuminance, 0)),
    ]);
    const attPts: [number, number][] = timeline.map((pt) => [
      xToPx(pt.twilightMin),
      yToPx(finiteOr(pt.attenuatedLuminance, 0)),
    ]);

    const peakHex = event.peakColorHex || peakPoint?.hex || '#f7b045';

    // 4a. Attenuated Luminance filled luminous gradient area
    if (attPts.length >= 2) {
      const areaGrad = ctx.createLinearGradient(0, plotTop, 0, plotTop + plotH);
      areaGrad.addColorStop(0, hexToRgba(peakHex, 0.44));
      areaGrad.addColorStop(0.55, hexToRgba(peakHex, 0.16));
      areaGrad.addColorStop(1, hexToRgba(peakHex, 0.02));

      ctx.beginPath();
      ctx.moveTo(attPts[0][0], plotTop + plotH);
      ctx.lineTo(attPts[0][0], attPts[0][1]);
      traceSmoothPath(ctx, attPts, plotTop, plotTop + plotH);
      ctx.lineTo(attPts[attPts.length - 1][0], plotTop + plotH);
      ctx.closePath();
      ctx.fillStyle = areaGrad;
      ctx.fill();
    }

    // 4b. Raw Luminance dashed muted gold curve (clear-air potential)
    ctx.save();
    ctx.beginPath();
    traceSmoothPath(ctx, rawPts, plotTop, plotTop + plotH);
    ctx.strokeStyle = 'rgba(247, 176, 69, 0.54)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.restore();

    // 4c. Attenuated Luminance luminous stroke (horizontally tinted by timeline sRGB)
    const strokeGrad = ctx.createLinearGradient(padLeft, 0, padLeft + plotW, 0);
    for (let i = 0; i < timeline.length; i++) {
      const pt = timeline[i];
      const stop = clamp((pt.twilightMin - minT) / spanT, 0, 1);
      // Lift very dark ends slightly so the curve stays legible against dark slate
      strokeGrad.addColorStop(
        stop,
        pt.attenuatedLuminance > 6 ? pt.hex || peakHex : 'rgba(180, 152, 128, 0.65)',
      );
    }

    ctx.save();
    ctx.beginPath();
    traceSmoothPath(ctx, attPts, plotTop, plotTop + plotH);
    ctx.strokeStyle = hexToRgba(peakHex, 0.25);
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.strokeStyle = strokeGrad;
    ctx.lineWidth = 2.25;
    ctx.stroke();
    ctx.restore();

    // 4d. Peak Marker Dot & Readout
    if (peakPoint && peakPoint.attenuatedLuminance > 1) {
      const pxPeak = xToPx(peakPoint.twilightMin);
      const pyPeak = yToPx(peakPoint.attenuatedLuminance);
      const pHex = peakPoint.hex || peakHex;

      ctx.save();
      ctx.beginPath();
      ctx.arc(pxPeak, pyPeak, 7, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(pHex, 0.26);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(pxPeak, pyPeak, 4, 0, Math.PI * 2);
      ctx.fillStyle = pHex;
      ctx.fill();
      ctx.strokeStyle = '#f2ede4';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();

      const peakLabel = isZh
        ? `峰值 ${peakPoint.clockLabel} · ${Math.round(peakPoint.attenuatedLuminance)}`
        : `Peak ${peakPoint.clockLabel} · ${Math.round(peakPoint.attenuatedLuminance)}`;
      const pillX = clamp(pxPeak, padLeft + 62, padLeft + plotW - 62);
      const pillY = pyPeak - 17 > plotTop + 13 ? pyPeak - 17 : pyPeak + 18;
      drawCanvasPill(ctx, pillX, pillY, peakLabel, {
        bg: 'rgba(13, 17, 24, 0.88)',
        border: hexToRgba(pHex, 0.72),
        color: '#f2ede4',
        fontSize: 9.5,
      });
    }

    ctx.restore(); // End plot clip

    // 5. Plot border
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padLeft + 0.5, plotTop + 0.5, plotW - 1, plotH - 1);

    // 6. Hover subtle vertical indicator (when hovering different point than selected)
    if (hoverInfo && (!activePoint || hoverInfo.point.twilightMin !== activePoint.twilightMin)) {
      const hx = Math.round(xToPx(hoverInfo.point.twilightMin)) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.28)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, stripTop);
      ctx.lineTo(hx, plotTop + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // 7. Active selectedTwilightMin Vertical Needle (spans BOTH sRGB strip & curve plot!)
    if (activePoint) {
      const sx = Math.round(xToPx(activePoint.twilightMin)) + 0.5;
      const syAtt = yToPx(activePoint.attenuatedLuminance);
      const syRaw = yToPx(activePoint.rawLuminance);
      const aHex = activePoint.hex || '#f7b045';

      ctx.save();
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.86)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, stripTop - 3);
      ctx.lineTo(sx, plotTop + plotH);
      ctx.stroke();

      // Top selector diamond on sRGB strip
      ctx.fillStyle = '#f2ede4';
      ctx.strokeStyle = '#0d1118';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sx, stripTop - 5);
      ctx.lineTo(sx + 5, stripTop + 1);
      ctx.lineTo(sx, stripTop + 6);
      ctx.lineTo(sx - 5, stripTop + 1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Raw curve intercept ring
      ctx.beginPath();
      ctx.arc(sx, syRaw, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#0d1118';
      ctx.fill();
      ctx.strokeStyle = 'rgba(247, 176, 69, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Attenuated curve glowing active handle dot
      ctx.beginPath();
      ctx.arc(sx, syAtt, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = aHex;
      ctx.fill();
      ctx.strokeStyle = '#f2ede4';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // 8. Left Y-axis ticks (0..100 Luminance)
    ctx.save();
    ctx.font = `500 10px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#9aa6b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yv of [0, 25, 50, 75, 100]) {
      const py = yToPx(yv);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(padLeft - 4, py);
      ctx.lineTo(padLeft, py);
      ctx.stroke();
      ctx.fillText(`${yv}`, padLeft - 7, py);
    }

    ctx.save();
    ctx.translate(14, plotTop + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 9.5px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#7c889b';
    ctx.textAlign = 'center';
    ctx.fillText(isZh ? '亮度指数' : 'Luminance', 0, 0);
    ctx.restore();

    // 9. Bottom X-axis ticks (Clock HH:mm + signed offset)
    const tickMinutes: number[] = [];
    const tickStep = isCompact ? 10 : 5;
    for (let m = Math.ceil(minT / tickStep) * tickStep; m <= maxT; m += tickStep) {
      tickMinutes.push(m);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tm of tickMinutes) {
      const pt = findClosestTimelinePoint(timeline, tm);
      if (!pt) continue;
      const px = xToPx(tm);
      const isHorizon = tm === 0;

      ctx.strokeStyle = isHorizon
        ? 'rgba(247, 176, 69, 0.72)'
        : 'rgba(242, 237, 228, 0.22)';
      ctx.beginPath();
      ctx.moveTo(px, plotTop + plotH);
      ctx.lineTo(px, plotTop + plotH + 4);
      ctx.stroke();

      ctx.font = `500 10px ${MONO_FONT_FAMILY}`;
      ctx.fillStyle = isHorizon ? '#f7b045' : '#cbd3e0';
      ctx.fillText(pt.clockLabel, px, plotTop + plotH + 7);

      ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
      ctx.fillStyle = isHorizon ? 'rgba(247, 176, 69, 0.85)' : '#7c889b';
      const offsetTxt = isHorizon
        ? event.geometry.kind === 'sunrise'
          ? isZh
            ? '日出'
            : 'SR'
          : isZh
            ? '日落'
            : 'SS'
        : formatSignedOffsetMin(pt.signedOffsetMin);
      ctx.fillText(offsetTxt, px, plotTop + plotH + 21);
    }
    ctx.restore();

    ctx.restore();
  }, [
    stageSize,
    padLeft,
    padRight,
    plotTop,
    padBottom,
    plotW,
    plotH,
    hasTimeline,
    timeline,
    minT,
    maxT,
    spanT,
    activePoint,
    peakPoint,
    hoverInfo,
    event.peakColorHex,
    event.geometry.kind,
    isZh,
    isCompact,
  ]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasTimeline) return;
    isDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const hit = mapClientXToMin(e.clientX);
    onSelectTwilightMin(hit.twilightMin);
    if (hit.point) {
      const rect = e.currentTarget.getBoundingClientRect();
      setHoverInfo({
        px: hit.px,
        py: clamp(e.clientY - rect.top, 0, stageSize.height),
        point: hit.point,
      });
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasTimeline) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rawPx = e.clientX - rect.left;
    const rawPy = e.clientY - rect.top;

    if (!isDraggingRef.current && (rawPx < padLeft || rawPx > padLeft + plotW)) {
      setHoverInfo(null);
      return;
    }

    const hit = mapClientXToMin(e.clientX);
    if (isDraggingRef.current) {
      onSelectTwilightMin(hit.twilightMin);
    }
    if (hit.point) {
      setHoverInfo({
        px: hit.px,
        py: clamp(rawPy, 0, stageSize.height),
        point: hit.point,
      });
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!hasTimeline) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSelectTwilightMin(clamp(selectedTwilightMin - 1, minT, maxT));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSelectTwilightMin(clamp(selectedTwilightMin + 1, minT, maxT));
    }
  };

  const tooltipStyle = useMemo(() => {
    if (!hoverInfo) return undefined;
    const tipW = 212;
    const tipH = 148;
    const preferRight = hoverInfo.px + 14 + tipW < stageSize.width - 8;
    const left = preferRight
      ? hoverInfo.px + 14
      : Math.max(8, hoverInfo.px - tipW - 14);
    const top = clamp(
      plotTop + 8,
      8,
      Math.max(8, stageSize.height - tipH - 8),
    );
    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }, [hoverInfo, stageSize.width, stageSize.height, plotTop]);

  return (
    <section
      className="rs-chart-card"
      aria-label={isZh ? '霞光时序与晚霞比色卡' : 'Twilight Glow Timeline and Color Swatch'}
    >
      <header className="rs-chart-header">
        <div className="rs-chart-title-group">
          <div className="rs-chart-title-row">
            <Sparkles size={15} color="var(--accent-amber)" aria-hidden="true" />
            <h3 className="rs-chart-title">
              {isZh ? '霞光时序 & 晚霞比色卡' : 'Twilight Glow Timeline & Color Swatch'}
            </h3>
          </div>
          <div className="rs-chart-subtitle">
            <span>
              {isZh
                ? '拖拽或点击时间轴与上方大气截面图同步'
                : 'Click or drag anywhere to scrub & sync with cross-section'}
            </span>
          </div>
        </div>

        <div className="rs-chart-controls">
          {peakPoint && (
            <div className="rs-peak-chip">
              <span
                className="rs-color-chip"
                style={{ background: event.peakColorHex || peakPoint.hex }}
              />
              <span className="rs-mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {isZh ? '峰值' : 'Peak'} {peakPoint.clockLabel} (
                {formatSignedOffsetMin(peakPoint.signedOffsetMin)})
              </span>
              <span className="rs-chart-meta-sep">·</span>
              <span className="rs-mono" style={{ color: 'var(--accent-amber)' }}>
                {finiteOr(event.vividnessIndex, 0).toFixed(2)}{' '}
                {getVividnessTierLabel(event.tier, locale)}
              </span>
            </div>
          )}
        </div>
      </header>

      <div
        ref={stageRef}
        className="rs-canvas-stage rs-canvas-stage--timeline"
        tabIndex={0}
        role="slider"
        aria-label={isZh ? '霞光时序选择' : 'Glow timeline scrubber'}
        aria-valuemin={minT}
        aria-valuemax={maxT}
        aria-valuenow={selectedTwilightMin}
        aria-valuetext={
          activePoint
            ? `${activePoint.clockLabel} (${formatSignedOffsetMin(activePoint.signedOffsetMin)})`
            : undefined
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (!isDraggingRef.current) setHoverInfo(null);
        }}
        onKeyDown={handleKeyDown}
      >
        {hasTimeline ? (
          <canvas ref={canvasRef} className="rs-canvas-el" />
        ) : (
          <div className="rs-empty-state">
            {isZh ? '暂无霞光时序数据' : 'Glow timeline data unavailable'}
          </div>
        )}

        {hoverInfo && tooltipStyle && (
          <div className="rs-tooltip" style={tooltipStyle}>
            <div className="rs-tooltip-head">
              <span>
                {hoverInfo.point.clockLabel}{' '}
                <span style={{ color: 'var(--accent-amber)', fontWeight: 500 }}>
                  ({formatSignedOffsetMin(hoverInfo.point.signedOffsetMin)})
                </span>
              </span>
              <span
                style={{
                  color: getBrightnessClassColor(hoverInfo.point.brightnessClass),
                  fontSize: '0.7rem',
                }}
              >
                {getBrightnessClassLabel(hoverInfo.point.brightnessClass, locale)}
              </span>
            </div>
            <div className="rs-tooltip-grid">
              <span className="rs-tooltip-k">{isZh ? '模拟霞色' : 'Sky Swatch'}</span>
              <span className="rs-tooltip-v rs-tooltip-swatch-row">
                <span
                  className="rs-color-chip"
                  style={{ background: hoverInfo.point.hex }}
                />
                {hoverInfo.point.hex.toUpperCase()}
              </span>

              <span className="rs-tooltip-k">{isZh ? '太阳高度角' : 'Solar Elev.'}</span>
              <span className="rs-tooltip-v">
                {finiteOr(hoverInfo.point.solarElevationDeg, 0).toFixed(2)}°
              </span>

              <span className="rs-tooltip-k">{isZh ? '衰减后 / 原始' : 'Atten. / Raw'}</span>
              <span className="rs-tooltip-v">
                {Math.round(finiteOr(hoverInfo.point.attenuatedLuminance, 0))} /{' '}
                <span style={{ color: 'var(--text-secondary)' }}>
                  {Math.round(finiteOr(hoverInfo.point.rawLuminance, 0))}
                </span>
              </span>

              <span className="rs-tooltip-k">{isZh ? '550nm 透过率' : 'T(550nm)'}</span>
              <span className="rs-tooltip-v">
                {(clamp(finiteOr(hoverInfo.point.transmittance550, 0), 0, 1) * 100).toFixed(1)}%
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="rs-legend-bar">
        <div className="rs-legend-items">
          <span className="rs-legend-item">
            <span
              className="rs-legend-line"
              style={{ borderColor: event.peakColorHex || 'var(--accent-vermilion)' }}
            />
            {isZh ? '实际衰减亮度 (含AOD与遮挡)' : 'Attenuated Luminance (AOD + Blocking)'}
          </span>
          <span className="rs-legend-item">
            <span
              className="rs-legend-line rs-legend-line--dashed"
              style={{ borderColor: 'rgba(247, 176, 69, 0.7)' }}
            />
            {isZh ? '晴空潜在亮度' : 'Raw Clear-Air Luminance'}
          </span>
        </div>

        <div className="rs-legend-items rs-mono" style={{ color: 'var(--text-muted)' }}>
          <span>
            {isZh ? '雾霾折损' : 'Haze Penalty'}:{' '}
            <strong style={{ color: 'var(--text-secondary)' }}>
              -{Math.round(finiteOr(event.aerosol.hazePenaltyPct, 0))}%
            </strong>
          </span>
          <span>
            {isZh ? '有效窗' : 'Window'}:{' '}
            <strong style={{ color: 'var(--text-secondary)' }}>
              {event.shootBrief.windowStartClock}–{event.shootBrief.windowEndClock}
            </strong>
          </span>
        </div>
      </div>
    </section>
  );
}

export default GlowTimelineChart;
