import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Compass, Pause, Play, Sunrise, Sunset } from 'lucide-react';
import {
  EARTH_RADIUS_KM,
  STANDARD_PRESSURE_ALTITUDE_KM,
} from '../../engine/types';
import type { EventForecast, Locale, PressureLevelHpa } from '../../engine/types';
import {
  MONO_FONT_FAMILY,
  SANS_FONT_FAMILY,
  altitudeToApproxPressureHpa,
  bilinearSample,
  buildAxisLookup,
  clamp,
  drawCanvasPill,
  extractContourPolylines,
  findClosestTimelinePoint,
  finiteOr,
  formatSignedOffsetMin,
  getBrightnessClassColor,
  getBrightnessClassLabel,
  hexToRgba,
  interpolate1D,
  sampleFieldColor,
  useContainerSize,
} from './chartUtils';
import './charts.css';

export interface AtmosphericCrossSectionProps {
  event: EventForecast;
  locale: Locale;
  selectedTwilightMin: number;
  onSelectTwilightMin: (min: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
}

type FieldMode = 'rh_cloud' | 'cloud';

interface HoverProbe {
  px: number;
  py: number;
  distKm: number;
  altKm: number;
  pressureHpa: number;
  rh: number;
  cloud: number;
  tempC: number;
  extinction: number;
}

const DIST_MIN_KM = -100;
const DIST_MAX_KM = 650;
const ALT_MIN_KM = 0;
const ALT_MAX_KM = 18;

const RIGHT_PRESSURE_TICKS: readonly PressureLevelHpa[] = [
  1000, 850, 700, 500, 300, 200, 150,
];

const ELEVATION_ANGLES_DEG = [0, 2, 5, 10, 30] as const;

const ISOTHERM_LEVELS = [
  { temp: 0, label: '0°C', color: 'rgba(242, 237, 228, 0.86)', dash: [] as number[], width: 1.35 },
  { temp: -20, label: '-20°C', color: 'rgba(154, 212, 255, 0.94)', dash: [6, 4], width: 1.85 },
  { temp: -40, label: '-40°C', color: 'rgba(196, 226, 255, 0.84)', dash: [2, 4], width: 1.5 },
] as const;

const AEROSOL_LEVELS = [
  { level: 0.01, label: '0.01', color: 'rgba(238, 128, 86, 0.52)', dash: [3, 4], width: 1.1 },
  { level: 0.02, label: '0.02 km⁻¹', color: 'rgba(240, 92, 58, 0.95)', dash: [] as number[], width: 2.2 },
  { level: 0.05, label: '0.05', color: 'rgba(236, 72, 72, 0.82)', dash: [6, 3], width: 1.45 },
  { level: 0.1, label: '0.10', color: 'rgba(226, 54, 82, 0.9)', dash: [2, 3], width: 1.5 },
] as const;

function pickLabelAnchor(
  polylines: readonly (readonly [number, number][])[],
  preferX: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = Infinity;

  for (const line of polylines) {
    if (line.length < 2) continue;
    for (let i = 0; i < line.length; i++) {
      const [x, y] = line[i];
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      const score = Math.abs(x - preferX);
      if (score < bestScore) {
        bestScore = score;
        best = [x, y];
      }
    }
  }
  return best;
}

export function AtmosphericCrossSection({
  event,
  locale,
  selectedTwilightMin,
  onSelectTwilightMin,
  isPlaying,
  onTogglePlay,
}: AtmosphericCrossSectionProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [fieldMode, setFieldMode] = useState<FieldMode>('rh_cloud');
  const [showIsotherms, setShowIsotherms] = useState(true);
  const [showAerosol, setShowAerosol] = useState(true);
  const [showElevation, setShowElevation] = useState(true);
  const [showSolarRays, setShowSolarRays] = useState(true);
  const [hoverProbe, setHoverProbe] = useState<HoverProbe | null>(null);

  const stageSize = useContainerSize(stageRef, 760, 392);
  const isZh = locale === 'zh';

  const cs = event.crossSection;
  const hasGrid =
    cs.distancesKm.length >= 2 &&
    cs.altitudesKm.length >= 2 &&
    cs.rhGrid.length >= 2 &&
    cs.cloudGrid.length >= 2;

  const isCompact = stageSize.width < 560;
  const padLeft = isCompact ? 42 : 52;
  const padRight = isCompact ? 48 : 62;
  const padTop = 30;
  const padBottom = 42;
  const plotW = Math.max(1, stageSize.width - padLeft - padRight);
  const plotH = Math.max(1, stageSize.height - padTop - padBottom);

  const sortedTimeline = useMemo(
    () => [...event.timeline].sort((a, b) => a.twilightMin - b.twilightMin),
    [event.timeline],
  );

  const timelineMin = sortedTimeline.length > 0 ? sortedTimeline[0].twilightMin : -5;
  const timelineMax =
    sortedTimeline.length > 0
      ? sortedTimeline[sortedTimeline.length - 1].twilightMin
      : 35;

  const activePoint = useMemo(
    () => findClosestTimelinePoint(sortedTimeline, selectedTwilightMin),
    [sortedTimeline, selectedTwilightMin],
  );

  const scrubberTickLabels = useMemo(() => {
    const fracs = [0, 0.25, 0.5, 0.75, 1];
    return fracs.map((f) => {
      const t = Math.round(timelineMin + f * (timelineMax - timelineMin));
      const pt = findClosestTimelinePoint(sortedTimeline, t);
      if (pt) {
        return pt.signedOffsetMin === 0
          ? event.geometry.kind === 'sunrise'
            ? isZh
              ? '日出 0m'
              : 'Sunrise'
            : isZh
              ? '日落 0m'
              : 'Sunset'
          : `${pt.clockLabel} (${formatSignedOffsetMin(pt.signedOffsetMin)})`;
      }
      const signed = event.geometry.kind === 'sunrise' ? -t : t;
      return formatSignedOffsetMin(signed);
    });
  }, [timelineMin, timelineMax, sortedTimeline, event.geometry.kind, isZh]);

  // Precompute marching-squares contour polylines only when grid changes
  const isothermContours = useMemo(() => {
    if (!hasGrid || cs.tempGrid.length < 2) return [];
    return ISOTHERM_LEVELS.map((spec) => ({
      ...spec,
      polylines: extractContourPolylines(
        cs.tempGrid,
        cs.distancesKm,
        cs.altitudesKm,
        spec.temp,
        1,
      ),
    }));
  }, [hasGrid, cs.tempGrid, cs.distancesKm, cs.altitudesKm]);

  const aerosolContours = useMemo(() => {
    if (!hasGrid || cs.extinctionGrid.length < 2) return [];
    return AEROSOL_LEVELS.map((spec) => ({
      ...spec,
      polylines: extractContourPolylines(
        cs.extinctionGrid,
        cs.distancesKm,
        cs.altitudesKm,
        spec.level,
        1,
      ),
    }));
  }, [hasGrid, cs.extinctionGrid, cs.distancesKm, cs.altitudesKm]);

  // Render continuous bilinear 2D heatmap into an offscreen pixel buffer (cached)
  useEffect(() => {
    if (!hasGrid || plotW < 4 || plotH < 4) {
      heatmapCanvasRef.current = null;
      return;
    }

    const bufW = Math.min(900, Math.max(64, Math.round(plotW)));
    const bufH = Math.min(500, Math.max(64, Math.round(plotH)));

    let offscreen = heatmapCanvasRef.current;
    if (!offscreen) {
      offscreen = document.createElement('canvas');
      heatmapCanvasRef.current = offscreen;
    }
    if (offscreen.width !== bufW || offscreen.height !== bufH) {
      offscreen.width = bufW;
      offscreen.height = bufH;
    }

    const octx = offscreen.getContext('2d');
    if (!octx) return;

    const img = octx.createImageData(bufW, bufH);
    const data = img.data;

    const xLook = buildAxisLookup(
      cs.distancesKm,
      bufW,
      DIST_MIN_KM,
      DIST_MAX_KM,
      false,
    );
    const yLook = buildAxisLookup(
      cs.altitudesKm,
      bufH,
      ALT_MIN_KM,
      ALT_MAX_KM,
      true,
    );

    const rhGrid = cs.rhGrid;
    const cloudGrid = cs.cloudGrid;
    const maxRowRh = rhGrid.length - 1;
    const maxRowCl = cloudGrid.length - 1;

    for (let py = 0; py < bufH; py++) {
      const iy0 = Math.min(yLook.i0[py], maxRowRh);
      const iy1 = Math.min(yLook.i1[py], maxRowRh);
      const ty = yLook.t[py];
      const rhR0 = rhGrid[iy0];
      const rhR1 = rhGrid[iy1];

      const cy0 = Math.min(yLook.i0[py], maxRowCl);
      const cy1 = Math.min(yLook.i1[py], maxRowCl);
      const clR0 = cloudGrid[cy0];
      const clR1 = cloudGrid[cy1];
      if (!rhR0 || !rhR1 || !clR0 || !clR1) continue;

      const maxColRh = rhR0.length - 1;
      const maxColCl = clR0.length - 1;
      const rowOffset = py * bufW * 4;

      for (let px = 0; px < bufW; px++) {
        const ix0 = Math.min(xLook.i0[px], maxColRh);
        const ix1 = Math.min(xLook.i1[px], maxColRh);
        const tx = xLook.t[px];

        const rh00 = rhR0[ix0] ?? 0;
        const rh10 = rhR0[ix1] ?? rh00;
        const rh01 = rhR1[ix0] ?? rh00;
        const rh11 = rhR1[ix1] ?? rh01;
        const rhTop = rh00 + (rh10 - rh00) * tx;
        const rhBot = rh01 + (rh11 - rh01) * tx;
        const rhVal = rhTop + (rhBot - rhTop) * ty;

        const cx0 = Math.min(xLook.i0[px], maxColCl);
        const cx1 = Math.min(xLook.i1[px], maxColCl);
        const cl00 = clR0[cx0] ?? 0;
        const cl10 = clR0[cx1] ?? cl00;
        const cl01 = clR1[cx0] ?? cl00;
        const cl11 = clR1[cx1] ?? cl01;
        const clTop = cl00 + (cl10 - cl00) * tx;
        const clBot = cl01 + (cl11 - cl01) * tx;
        const clVal = clTop + (clBot - clTop) * ty;

        const [r, g, b] = sampleFieldColor(rhVal, clVal, fieldMode);
        const idx = rowOffset + px * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    octx.putImageData(img, 0, 0);
  }, [hasGrid, cs.distancesKm, cs.altitudesKm, cs.rhGrid, cs.cloudGrid, fieldMode, plotW, plotH]);

  // Main high-DPI composite canvas render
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

    const xToPx = (dKm: number) =>
      padLeft + ((dKm - DIST_MIN_KM) / (DIST_MAX_KM - DIST_MIN_KM)) * plotW;
    const yToPx = (aKm: number) =>
      padTop + (1 - (aKm - ALT_MIN_KM) / (ALT_MAX_KM - ALT_MIN_KM)) * plotH;

    // 1. Base background
    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, W, H);

    // 2. Plot area clipped layers
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop, plotW, plotH);
    ctx.clip();

    // 2a. Cached continuous bilinear heatmap
    if (heatmapCanvasRef.current) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(heatmapCanvasRef.current, padLeft, padTop, plotW, plotH);
    } else {
      ctx.fillStyle = '#141a24';
      ctx.fillRect(padLeft, padTop, plotW, plotH);
    }

    // 2b. Subtle spatial reference grid
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.08)';
    ctx.lineWidth = 1;
    for (let d = -100; d <= 600; d += 100) {
      const gx = Math.round(xToPx(d)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, padTop);
      ctx.lineTo(gx, padTop + plotH);
      ctx.stroke();
    }
    for (let a = 3; a <= 15; a += 3) {
      const gy = Math.round(yToPx(a)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padLeft, gy);
      ctx.lineTo(padLeft + plotW, gy);
      ctx.stroke();
    }

    // 2c. Aerosol Extinction Contours
    if (showAerosol && aerosolContours.length > 0) {
      for (const group of aerosolContours) {
        if (group.polylines.length === 0) continue;
        ctx.save();
        ctx.strokeStyle = group.color;
        ctx.lineWidth = group.width;
        ctx.setLineDash([...group.dash]);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (const poly of group.polylines) {
          if (poly.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(xToPx(poly[0][0]), yToPx(poly[0][1]));
          for (let i = 1; i < poly.length; i++) {
            ctx.lineTo(xToPx(poly[i][0]), yToPx(poly[i][1]));
          }
          ctx.stroke();
        }
        ctx.restore();

        // Label key 0.02 km^-1 cutoff and 0.05/0.10 if present
        if (group.level === 0.02 || group.level === 0.05) {
          const anchor = pickLabelAnchor(
            group.polylines,
            group.level === 0.02 ? 260 : 140,
            40,
            580,
            0.35,
            6.5,
          );
          if (anchor) {
            drawCanvasPill(ctx, xToPx(anchor[0]), yToPx(anchor[1]), group.label, {
              bg: 'rgba(20, 12, 12, 0.86)',
              border:
                group.level === 0.02
                  ? 'rgba(240, 92, 58, 0.72)'
                  : 'rgba(236, 72, 72, 0.45)',
              color: group.level === 0.02 ? '#ff8b6e' : '#f2a49c',
              fontSize: 9.5,
              padX: 4.5,
              padY: 2,
            });
          }
        }
      }
    }

    // 2d. Isotherms (0°C, -20°C, -40°C)
    if (showIsotherms && isothermContours.length > 0) {
      for (let gi = 0; gi < isothermContours.length; gi++) {
        const group = isothermContours[gi];
        if (group.polylines.length === 0) continue;
        ctx.save();
        ctx.strokeStyle = group.color;
        ctx.lineWidth = group.width;
        ctx.setLineDash([...group.dash]);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (const poly of group.polylines) {
          if (poly.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(xToPx(poly[0][0]), yToPx(poly[0][1]));
          for (let i = 1; i < poly.length; i++) {
            ctx.lineTo(xToPx(poly[i][0]), yToPx(poly[i][1]));
          }
          ctx.stroke();
        }
        ctx.restore();

        const anchor = pickLabelAnchor(
          group.polylines,
          465 + gi * 36,
          120,
          610,
          0.8,
          16.8,
        );
        if (anchor) {
          drawCanvasPill(ctx, xToPx(anchor[0]), yToPx(anchor[1]), group.label, {
            bg: 'rgba(13, 17, 24, 0.82)',
            border:
              group.temp === -20
                ? 'rgba(154, 212, 255, 0.55)'
                : 'rgba(242, 237, 228, 0.25)',
            color: group.color,
            fontSize: 9.5,
            padX: 4.5,
            padY: 2,
          });
        }
      }
    }

    // Terrain at observer (0 km)
    const terrainAt0 =
      cs.terrainKm.length > 0 && cs.distancesKm.length > 0
        ? clamp(interpolate1D(cs.distancesKm, cs.terrainKm, 0), 0, 8)
        : 0;

    // 2e. Observer Elevation Sightlines (0°, 2°, 5° highlighted, 10°, 30°)
    if (showElevation) {
      for (const deg of ELEVATION_ANGLES_DEG) {
        const rad = (deg * Math.PI) / 180;
        const tanPhi = Math.tan(rad);
        const isCutoff = deg === 5;

        ctx.save();
        ctx.strokeStyle = isCutoff
          ? 'rgba(247, 176, 69, 0.72)'
          : 'rgba(242, 237, 228, 0.26)';
        ctx.lineWidth = isCutoff ? 1.45 : 1;
        ctx.setLineDash(isCutoff ? [5, 3] : [2, 4]);
        ctx.beginPath();

        let labelPt: [number, number] | null = null;
        const steps = 90;
        for (let s = 0; s <= steps; s++) {
          const l = (s / steps) * DIST_MAX_KM;
          const h = terrainAt0 + l * tanPhi + (l * l) / (2 * EARTH_RADIUS_KM);
          const px = xToPx(l);
          const py = yToPx(h);
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);

          if (h <= ALT_MAX_KM - 0.9 && l <= DIST_MAX_KM - 24) {
            labelPt = [l, h];
          }
          if (h > ALT_MAX_KM + 1) break;
        }
        ctx.stroke();
        ctx.restore();

        if (labelPt) {
          const isCompact = plotW < 440;
          if (isCompact && deg === 30) {
            continue;
          }
          const labelX = xToPx(labelPt[0]);
          const labelY = yToPx(labelPt[1]);
          ctx.save();
          ctx.font = `500 ${isCompact ? 8.5 : 9.5}px ${MONO_FONT_FAMILY}`;
          ctx.fillStyle = isCutoff
            ? 'rgba(247, 176, 69, 0.95)'
            : 'rgba(220, 224, 234, 0.65)';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          const cutoffLabel = isCompact
            ? isZh
              ? '5° 界'
              : '5°'
            : isZh
              ? '5° 地平遮挡界'
              : '5° Horizon';
          ctx.fillText(
            isCutoff ? cutoffLabel : `${deg}°`,
            labelX - 2,
            labelY - 2,
          );
          ctx.restore();
        }
      }
    }

    // 2f. Animated Parabolic Solar Ray-Tracing Overlay
    if (showSolarRays && activePoint) {
      const hX = clamp(finiteOr(event.aerosol.equivalentSurfaceHeightKm, 0), 0, 8);
      const vKmMin = finiteOr(event.geometry.linearSpeedKmMin, 20);
      const l0Active = finiteOr(activePoint.rayVertexKm, vKmMin * activePoint.twilightMin);
      const glowHex = activePoint.hex || event.peakColorHex || '#f7b045';

      // Subtle Earth shadow veil below tangent parabola on observer side (l <= l0)
      ctx.save();
      ctx.beginPath();
      const shadowEnd = clamp(l0Active, DIST_MIN_KM, DIST_MAX_KM);
      if (shadowEnd > DIST_MIN_KM) {
        const steps = 64;
        ctx.moveTo(xToPx(DIST_MIN_KM), yToPx(ALT_MIN_KM));
        for (let s = 0; s <= steps; s++) {
          const l = DIST_MIN_KM + (s / steps) * (shadowEnd - DIST_MIN_KM);
          const h = ((l - l0Active) * (l - l0Active)) / (2 * EARTH_RADIUS_KM);
          ctx.lineTo(xToPx(l), yToPx(Math.min(h, ALT_MAX_KM + 1)));
        }
        ctx.lineTo(xToPx(shadowEnd), yToPx(ALT_MIN_KM));
        ctx.closePath();
        ctx.fillStyle = 'rgba(7, 10, 18, 0.34)';
        ctx.fill();
      }
      ctx.restore();

      // Ghosted trajectory parabolas for earlier/later minutes
      const ghostOffsets = [-10, -5, 5, 10];
      for (const dt of ghostOffsets) {
        const tGhost = activePoint.twilightMin + dt;
        if (tGhost < timelineMin - 1 || tGhost > timelineMax + 1) continue;
        const ghostPt = findClosestTimelinePoint(event.timeline, tGhost);
        const l0Ghost = ghostPt
          ? finiteOr(ghostPt.rayVertexKm, vKmMin * tGhost)
          : vKmMin * tGhost;

        ctx.save();
        ctx.strokeStyle = 'rgba(247, 176, 69, 0.16)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        const steps = 90;
        for (let s = 0; s <= steps; s++) {
          const l = DIST_MIN_KM + (s / steps) * (DIST_MAX_KM - DIST_MIN_KM);
          const h = hX + ((l - l0Ghost) * (l - l0Ghost)) / (2 * EARTH_RADIUS_KM);
          const px = xToPx(l);
          const py = yToPx(h);
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Subtle translucent haze extinction wedge between h_earth(l) and h_earth(l) + h_x
      if (hX > 0.15) {
        ctx.save();
        ctx.beginPath();
        const steps = 96;
        for (let s = 0; s <= steps; s++) {
          const l = DIST_MIN_KM + (s / steps) * (DIST_MAX_KM - DIST_MIN_KM);
          const hTop = hX + ((l - l0Active) * (l - l0Active)) / (2 * EARTH_RADIUS_KM);
          const px = xToPx(l);
          const py = yToPx(hTop);
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        for (let s = steps; s >= 0; s--) {
          const l = DIST_MIN_KM + (s / steps) * (DIST_MAX_KM - DIST_MIN_KM);
          const hBot = ((l - l0Active) * (l - l0Active)) / (2 * EARTH_RADIUS_KM);
          ctx.lineTo(xToPx(l), yToPx(hBot));
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(238, 92, 58, 0.12)';
        ctx.fill();
        ctx.restore();
      }

      // Active Earth-tangent solar boundary parabola h(l) = (l - l0)^2 / (2R)
      ctx.save();
      ctx.strokeStyle = 'rgba(247, 176, 69, 0.56)';
      ctx.lineWidth = 1.35;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      const raySteps = 120;
      for (let s = 0; s <= raySteps; s++) {
        const l = DIST_MIN_KM + (s / raySteps) * (DIST_MAX_KM - DIST_MIN_KM);
        const h = ((l - l0Active) * (l - l0Active)) / (2 * EARTH_RADIUS_KM);
        const px = xToPx(l);
        const py = yToPx(h);
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();

      // Active Optical-Horizon Elevated Parabola h(l) + h_x (luminous warm gold/vermilion)
      ctx.save();
      // Soft halo pass
      ctx.strokeStyle = hexToRgba(glowHex, 0.34);
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      for (let s = 0; s <= raySteps; s++) {
        const l = DIST_MIN_KM + (s / raySteps) * (DIST_MAX_KM - DIST_MIN_KM);
        const h = hX + ((l - l0Active) * (l - l0Active)) / (2 * EARTH_RADIUS_KM);
        const px = xToPx(l);
        const py = yToPx(h);
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Crisp core curve
      const rayGrad = ctx.createLinearGradient(padLeft, padTop, padLeft + plotW, padTop + plotH);
      rayGrad.addColorStop(0, glowHex);
      rayGrad.addColorStop(0.55, '#f7b045');
      rayGrad.addColorStop(1, '#ee5c3a');
      ctx.strokeStyle = rayGrad;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();

      // Ray tangent vertex indicator at (l0, h_x)
      if (l0Active >= DIST_MIN_KM && l0Active <= DIST_MAX_KM) {
        const vx = xToPx(l0Active);
        const vy = yToPx(hX);
        ctx.save();
        ctx.beginPath();
        ctx.arc(vx, vy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#f7b045';
        ctx.fill();
        ctx.strokeStyle = '#0d1118';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        drawCanvasPill(
          ctx,
          clamp(vx, padLeft + 46, padLeft + plotW - 46),
          Math.max(padTop + 14, vy - 15),
          `l₀=${Math.round(l0Active)}km`,
          {
            bg: 'rgba(13, 17, 24, 0.88)',
            border: 'rgba(247, 176, 69, 0.55)',
            color: '#f7b045',
            fontSize: 9.5,
          },
        );
      }

      // Illuminated Cloud-Base Band painted in active minute's simulated sRGB glow color
      const cbKm = finiteOr(event.clouds.cloudBaseKm, 0);
      if (
        cbKm > 0.2 &&
        activePoint.illuminatedMinKm !== null &&
        activePoint.illuminatedMaxKm !== null &&
        Number.isFinite(activePoint.illuminatedMinKm) &&
        Number.isFinite(activePoint.illuminatedMaxKm)
      ) {
        const minSpan = clamp(
          Math.min(activePoint.illuminatedMinKm, activePoint.illuminatedMaxKm),
          DIST_MIN_KM,
          DIST_MAX_KM,
        );
        const maxSpan = clamp(
          Math.max(activePoint.illuminatedMinKm, activePoint.illuminatedMaxKm),
          DIST_MIN_KM,
          DIST_MAX_KM,
        );
        if (maxSpan - minSpan > 2) {
          const x1 = xToPx(minSpan);
          const x2 = xToPx(maxSpan);
          const bandTopKm = Math.min(
            ALT_MAX_KM,
            Math.max(cbKm + 0.55, Math.min(finiteOr(event.clouds.cloudTopKm, cbKm + 0.8), cbKm + 1.15)),
          );
          const yBot = yToPx(cbKm);
          const yTop = yToPx(bandTopKm);
          const bandH = Math.max(5, yBot - yTop);

          ctx.save();
          // Outer soft glow
          const bloom = ctx.createLinearGradient(0, yTop - 8, 0, yBot + 8);
          bloom.addColorStop(0, hexToRgba(glowHex, 0));
          bloom.addColorStop(0.5, hexToRgba(glowHex, 0.42));
          bloom.addColorStop(1, hexToRgba(glowHex, 0));
          ctx.fillStyle = bloom;
          ctx.fillRect(x1, yTop - 8, x2 - x1, bandH + 16);

          // Core illuminated cloud-base ribbon
          const ribbon = ctx.createLinearGradient(x1, 0, x2, 0);
          ribbon.addColorStop(0, hexToRgba(glowHex, 0.65));
          ribbon.addColorStop(0.2, hexToRgba(glowHex, 0.96));
          ribbon.addColorStop(0.8, hexToRgba(glowHex, 0.96));
          ribbon.addColorStop(1, hexToRgba(glowHex, 0.65));
          ctx.fillStyle = ribbon;
          ctx.fillRect(x1, yTop, x2 - x1, bandH);

          // Crisp highlight bottom edge of cloud base
          ctx.strokeStyle = 'rgba(255, 250, 240, 0.72)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x1, yBot);
          ctx.lineTo(x2, yBot);
          ctx.stroke();
          ctx.restore();

          const midX = clamp((x1 + x2) * 0.5, padLeft + 62, padLeft + plotW - 62);
          const labelY = yTop - 11 > padTop + 14 ? yTop - 11 : yBot + 14;
          drawCanvasPill(
            ctx,
            midX,
            labelY,
            isZh
              ? `受照云底 ${Math.round(minSpan)}..${Math.round(maxSpan)}km`
              : `Lit Base ${Math.round(minSpan)}..${Math.round(maxSpan)}km`,
            {
              bg: 'rgba(13, 17, 24, 0.88)',
              border: hexToRgba(glowHex, 0.85),
              color: glowHex,
              fontSize: 9.5,
            },
          );
        }
      }

      // Optional cloud-edge marker diamond along cloud base
      if (
        event.clouds.cloudEdgeDistanceKm !== null &&
        Number.isFinite(event.clouds.cloudEdgeDistanceKm) &&
        cbKm > 0.2
      ) {
        const ex = xToPx(clamp(event.clouds.cloudEdgeDistanceKm, DIST_MIN_KM, DIST_MAX_KM));
        const ey = yToPx(cbKm);
        ctx.save();
        ctx.fillStyle = '#45b2d9';
        ctx.strokeStyle = '#0d1118';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(ex, ey - 5);
        ctx.lineTo(ex + 5, ey);
        ctx.lineTo(ex, ey + 5);
        ctx.lineTo(ex - 5, ey);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2g. Terrain Profile Silhouette
    if (cs.terrainKm.length > 1 && cs.distancesKm.length > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(xToPx(cs.distancesKm[0]), yToPx(ALT_MIN_KM));
      const len = Math.min(cs.distancesKm.length, cs.terrainKm.length);
      for (let i = 0; i < len; i++) {
        ctx.lineTo(xToPx(cs.distancesKm[i]), yToPx(clamp(cs.terrainKm[i], 0, ALT_MAX_KM)));
      }
      ctx.lineTo(xToPx(cs.distancesKm[len - 1]), yToPx(ALT_MIN_KM));
      ctx.closePath();
      ctx.fillStyle = 'rgba(15, 19, 26, 0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(186, 146, 79, 0.6)';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();
    }

    // 2h. Observer Vertical Line & Local Cloud Layer Bar at x = 0 km
    const obsX = Math.round(xToPx(0)) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(obsX, padTop);
    ctx.lineTo(obsX, padTop + plotH);
    ctx.stroke();
    ctx.restore();

    // Vertical local cloud layer bar at x = 0 showing h_CB and h_CB_eq
    const localCb = clamp(finiteOr(event.clouds.cloudBaseKm, 0), 0, ALT_MAX_KM);
    const localCt = clamp(finiteOr(event.clouds.cloudTopKm, localCb), localCb, ALT_MAX_KM);
    const localHx = clamp(finiteOr(event.aerosol.equivalentSurfaceHeightKm, 0), 0, ALT_MAX_KM);
    const localCbEq = clamp(finiteOr(event.clouds.equivalentCloudBaseKm, 0), 0, ALT_MAX_KM);

    if (localHx > 0.08) {
      const yHx = yToPx(localHx);
      const y0 = yToPx(0);
      ctx.save();
      ctx.fillStyle = 'rgba(238, 92, 58, 0.28)';
      ctx.fillRect(obsX - 5, yHx, 10, Math.max(2, y0 - yHx));
      ctx.strokeStyle = 'rgba(238, 92, 58, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(obsX - 7, yHx);
      ctx.lineTo(obsX + 7, yHx);
      ctx.stroke();
      ctx.restore();
    }

    if (localCb > 0.2 && event.clouds.localCloudCoverPct > 3) {
      const yCb = yToPx(localCb);
      const yCt = yToPx(Math.max(localCt, localCb + 0.45));
      ctx.save();
      ctx.fillStyle = 'rgba(130, 206, 245, 0.36)';
      ctx.strokeStyle = 'rgba(176, 229, 255, 0.9)';
      ctx.lineWidth = 1.3;
      ctx.fillRect(obsX - 6, yCt, 12, Math.max(4, yCb - yCt));
      ctx.strokeRect(obsX - 6, yCt, 12, Math.max(4, yCb - yCt));
      ctx.restore();

      // Callout badges for h_CB & h_CB_eq
      drawCanvasPill(
        ctx,
        obsX + 10,
        clamp(yCb, padTop + 20, padTop + plotH - 22),
        `h_CB ${localCb.toFixed(1)} · eq ${localCbEq.toFixed(1)}km`,
        {
          bg: 'rgba(13, 17, 24, 0.86)',
          border: 'rgba(130, 206, 245, 0.5)',
          color: '#cdefff',
          fontSize: 9,
          padX: 4,
          padY: 2,
          align: 'left',
        },
      );
    }

    // Observer ground marker dot
    ctx.save();
    ctx.beginPath();
    ctx.arc(obsX, yToPx(terrainAt0), 4, 0, Math.PI * 2);
    ctx.fillStyle = '#f2ede4';
    ctx.fill();
    ctx.strokeStyle = '#0d1118';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // 2i. Hover crosshair lines inside plot
    if (hoverProbe) {
      ctx.save();
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.48)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverProbe.px, padTop);
      ctx.lineTo(hoverProbe.px, padTop + plotH);
      ctx.moveTo(padLeft, hoverProbe.py);
      ctx.lineTo(padLeft + plotW, hoverProbe.py);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hoverProbe.px, hoverProbe.py, 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(247, 176, 69, 0.9)';
      ctx.fill();
      ctx.strokeStyle = '#0d1118';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // End plot area clip

    // 3. Plot frame border
    ctx.strokeStyle = 'rgba(242, 237, 228, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW - 1, plotH - 1);

    // 4. Top directional bar: Observer + Sun direction arrow
    ctx.save();
    ctx.font = `600 10px ${MONO_FONT_FAMILY}`;
    ctx.textBaseline = 'middle';

    // Observer top badge
    drawCanvasPill(ctx, obsX, padTop - 14, isZh ? '观测点 0km' : 'OBS 0 km', {
      bg: 'rgba(247, 176, 69, 0.14)',
      border: 'rgba(247, 176, 69, 0.45)',
      color: '#f7b045',
      fontSize: 9.5,
      padX: 6,
      padY: 2.5,
    });

    // Sun direction arrow toward +650 km
    const sunLabel =
      event.geometry.kind === 'sunrise'
        ? isZh
          ? `朝向日出方向 (${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir}) →`
          : `Toward Sunrise (${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir}) →`
        : isZh
          ? `朝向日落方向 (${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir}) →`
          : `Toward Sunset (${Math.round(event.geometry.azimuthDeg)}° ${event.geometry.compassDir}) →`;

    ctx.font = `500 10.5px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#f7b045';
    ctx.textAlign = 'right';
    ctx.fillText(sunLabel, padLeft + plotW, padTop - 13);
    ctx.restore();

    // 5. Left Y-axis: Altitude (0..18 km)
    ctx.save();
    ctx.font = `500 10px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#9aa6b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let a = 0; a <= 18; a += 3) {
      const py = yToPx(a);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.25)';
      ctx.beginPath();
      ctx.moveTo(padLeft - 4, py);
      ctx.lineTo(padLeft, py);
      ctx.stroke();
      ctx.fillText(`${a}`, padLeft - 7, py);
    }

    // Left axis unit label
    ctx.save();
    ctx.translate(14, padTop + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 10px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#7c889b';
    ctx.textAlign = 'center';
    ctx.fillText(isZh ? '海拔高度 (km)' : 'Altitude (km)', 0, 0);
    ctx.restore();

    // 6. Secondary Right Y-axis: Standard Pressure Levels (hPa)
    ctx.font = `500 9.5px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#8b97aa';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const hpa of RIGHT_PRESSURE_TICKS) {
      const alt = STANDARD_PRESSURE_ALTITUDE_KM[hpa];
      if (alt < ALT_MIN_KM || alt > ALT_MAX_KM) continue;
      const py = yToPx(alt);
      ctx.strokeStyle = 'rgba(242, 237, 228, 0.28)';
      ctx.beginPath();
      ctx.moveTo(padLeft + plotW, py);
      ctx.lineTo(padLeft + plotW + 4, py);
      ctx.stroke();
      ctx.fillText(`${hpa}`, padLeft + plotW + 7, py);
    }
    ctx.font = `500 9px ${MONO_FONT_FAMILY}`;
    ctx.fillStyle = '#6e7a8d';
    ctx.fillText('hPa', padLeft + plotW + 7, padTop + 6);

    // 7. Bottom X-axis: Distance along solar azimuth (-100..+650 km)
    const xTicks = isCompact
      ? [-100, 0, 150, 300, 450, 600]
      : [-100, 0, 100, 200, 300, 400, 500, 600, 650];
    ctx.font = `500 10px ${MONO_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const d of xTicks) {
      const px = xToPx(d);
      ctx.strokeStyle =
        d === 0 ? 'rgba(247, 176, 69, 0.7)' : 'rgba(242, 237, 228, 0.25)';
      ctx.beginPath();
      ctx.moveTo(px, padTop + plotH);
      ctx.lineTo(px, padTop + plotH + 5);
      ctx.stroke();

      ctx.fillStyle = d === 0 ? '#f7b045' : '#9aa6b8';
      ctx.fillText(d > 0 ? `+${d}` : `${d}`, px, padTop + plotH + 7);
    }

    ctx.font = `500 10px ${SANS_FONT_FAMILY}`;
    ctx.fillStyle = '#7c889b';
    ctx.textAlign = 'center';
    ctx.fillText(
      isZh ? '沿太阳方位距离 (km)' : 'Distance Along Solar Azimuth (km)',
      padLeft + plotW / 2,
      padTop + plotH + 24,
    );
    ctx.restore();

    ctx.restore();
  }, [
    stageSize,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotW,
    plotH,
    hasGrid,
    cs,
    fieldMode,
    showIsotherms,
    showAerosol,
    showElevation,
    showSolarRays,
    isothermContours,
    aerosolContours,
    activePoint,
    event,
    hoverProbe,
    isZh,
    isCompact,
    timelineMin,
    timelineMax,
  ]);

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = stageRef.current;
    if (!el || !hasGrid) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (
      px < padLeft ||
      px > padLeft + plotW ||
      py < padTop ||
      py > padTop + plotH
    ) {
      setHoverProbe(null);
      return;
    }

    const distKm =
      DIST_MIN_KM + ((px - padLeft) / plotW) * (DIST_MAX_KM - DIST_MIN_KM);
    const altKm =
      ALT_MIN_KM + (1 - (py - padTop) / plotH) * (ALT_MAX_KM - ALT_MIN_KM);

    setHoverProbe({
      px,
      py,
      distKm,
      altKm,
      pressureHpa: altitudeToApproxPressureHpa(altKm),
      rh: clamp(bilinearSample(cs.rhGrid, cs.distancesKm, cs.altitudesKm, distKm, altKm), 0, 100),
      cloud: clamp(bilinearSample(cs.cloudGrid, cs.distancesKm, cs.altitudesKm, distKm, altKm), 0, 100),
      tempC: bilinearSample(cs.tempGrid, cs.distancesKm, cs.altitudesKm, distKm, altKm),
      extinction: Math.max(
        0,
        bilinearSample(cs.extinctionGrid, cs.distancesKm, cs.altitudesKm, distKm, altKm),
      ),
    });
  };

  // Tooltip clamping inside stage
  const tooltipStyle = useMemo(() => {
    if (!hoverProbe) return undefined;
    const tipW = 216;
    const tipH = 152;
    const preferRight = hoverProbe.px + 16 + tipW < stageSize.width - 8;
    const left = preferRight
      ? hoverProbe.px + 16
      : Math.max(8, hoverProbe.px - tipW - 16);
    const top = clamp(hoverProbe.py - tipH * 0.4, 8, Math.max(8, stageSize.height - tipH - 8));
    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }, [hoverProbe, stageSize.width, stageSize.height]);

  const activeHex = activePoint?.hex ?? event.peakColorHex ?? '#f7b045';
  const activeClock = activePoint?.clockLabel ?? event.geometry.localTimeStr;
  const activeOffset = activePoint
    ? formatSignedOffsetMin(activePoint.signedOffsetMin)
    : '0m';
  const activeClass = activePoint?.brightnessClass ?? 'invisible';

  return (
    <section
      className="rs-chart-card"
      aria-label={isZh ? '大气截面图' : 'Atmospheric Cross-Section'}
    >
      <header className="rs-chart-header">
        <div className="rs-chart-title-group">
          <div className="rs-chart-title-row">
            {event.geometry.kind === 'sunrise' ? (
              <Sunrise size={16} color="var(--accent-amber)" aria-hidden="true" />
            ) : (
              <Sunset size={16} color="var(--accent-vermilion)" aria-hidden="true" />
            )}
            <h3 className="rs-chart-title">
              {isZh ? '大气截面图 · 太阳方位光路剖面' : 'Atmospheric Cross-Section · Solar Ray Path'}
            </h3>
            <span className="rs-chart-eyebrow">
              {event.model.toUpperCase()}
            </span>
          </div>
          <div className="rs-chart-subtitle">
            <span className="rs-mono">
              <Compass
                size={12}
                style={{ verticalAlign: '-2px', marginRight: 4 }}
                aria-hidden="true"
              />
              {Math.round(event.geometry.azimuthDeg)}° {event.geometry.compassDir}
            </span>
            <span className="rs-chart-meta-sep">·</span>
            <span className="rs-mono">
              v = {finiteOr(event.geometry.linearSpeedKmMin, 0).toFixed(1)} km/min
            </span>
            <span className="rs-chart-meta-sep">·</span>
            <span className="rs-mono">
              h_CB {finiteOr(event.clouds.cloudBaseKm, 0).toFixed(1)} km (eq{' '}
              {finiteOr(event.clouds.equivalentCloudBaseKm, 0).toFixed(1)} km)
            </span>
            <span className="rs-chart-meta-sep">·</span>
            <span className="rs-mono">
              h_x {finiteOr(event.aerosol.equivalentSurfaceHeightKm, 0).toFixed(2)} km
            </span>
          </div>
        </div>

        <div className="rs-chart-controls">
          <div
            className="rs-segmented"
            role="group"
            aria-label={isZh ? '底图气象场切换' : 'Background field mode'}
          >
            <button
              type="button"
              className="rs-segmented-btn"
              aria-pressed={fieldMode === 'rh_cloud'}
              onClick={() => setFieldMode('rh_cloud')}
            >
              {isZh ? '湿度与云量' : 'RH + Cloud'}
            </button>
            <button
              type="button"
              className="rs-segmented-btn"
              aria-pressed={fieldMode === 'cloud'}
              onClick={() => setFieldMode('cloud')}
            >
              {isZh ? '纯云量' : 'Cloud Only'}
            </button>
          </div>

          <div className="rs-pill-group">
            <button
              type="button"
              className={`rs-toggle-pill ${showIsotherms ? 'rs-toggle-pill--active' : ''}`}
              aria-pressed={showIsotherms}
              onClick={() => setShowIsotherms((v) => !v)}
            >
              <span
                className="rs-pill-dot"
                style={{ background: 'rgb(154, 212, 255)' }}
              />
              {isZh ? '等温线' : 'Isotherms'}
            </button>
            <button
              type="button"
              className={`rs-toggle-pill ${showAerosol ? 'rs-toggle-pill--active' : ''}`}
              aria-pressed={showAerosol}
              onClick={() => setShowAerosol((v) => !v)}
            >
              <span
                className="rs-pill-dot"
                style={{ background: 'var(--accent-vermilion)' }}
              />
              {isZh ? '消光 β' : 'Aerosol β'}
            </button>
            <button
              type="button"
              className={`rs-toggle-pill ${showElevation ? 'rs-toggle-pill--active' : ''}`}
              aria-pressed={showElevation}
              onClick={() => setShowElevation((v) => !v)}
            >
              <span
                className="rs-pill-dot"
                style={{ background: 'var(--accent-amber)' }}
              />
              {isZh ? '仰角线' : 'Elevation'}
            </button>
            <button
              type="button"
              className={`rs-toggle-pill ${showSolarRays ? 'rs-toggle-pill--active' : ''}`}
              aria-pressed={showSolarRays}
              onClick={() => setShowSolarRays((v) => !v)}
            >
              <span
                className="rs-pill-dot"
                style={{ background: activeHex }}
              />
              {isZh ? '太阳光路' : 'Solar Rays'}
            </button>
          </div>
        </div>
      </header>

      <div
        ref={stageRef}
        className="rs-canvas-stage rs-canvas-stage--cross-section"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverProbe(null)}
      >
        {hasGrid ? (
          <canvas ref={canvasRef} className="rs-canvas-el" />
        ) : (
          <div className="rs-empty-state">
            {isZh ? '暂无大气截面网格数据' : 'Atmospheric cross-section grid unavailable'}
          </div>
        )}

        {hoverProbe && tooltipStyle && (
          <div className="rs-tooltip" style={tooltipStyle}>
            <div className="rs-tooltip-head">
              <span>
                {hoverProbe.distKm >= 0 ? '+' : ''}
                {hoverProbe.distKm.toFixed(0)} km
              </span>
              <span>
                {hoverProbe.altKm.toFixed(1)} km · ~{Math.round(hoverProbe.pressureHpa)} hPa
              </span>
            </div>
            <div className="rs-tooltip-grid">
              <span className="rs-tooltip-k">{isZh ? '相对湿度 RH' : 'Rel. Humidity'}</span>
              <span className="rs-tooltip-v">{hoverProbe.rh.toFixed(0)}%</span>

              <span className="rs-tooltip-k">{isZh ? '云量 Cloud' : 'Cloud Fraction'}</span>
              <span className="rs-tooltip-v">{hoverProbe.cloud.toFixed(0)}%</span>

              <span className="rs-tooltip-k">{isZh ? '气温 Temp' : 'Temperature'}</span>
              <span className="rs-tooltip-v">{hoverProbe.tempC.toFixed(1)}°C</span>

              <span className="rs-tooltip-k">{isZh ? '消光系数 β' : 'Aerosol β'}</span>
              <span
                className="rs-tooltip-v"
                style={{
                  color:
                    hoverProbe.extinction >= 0.02
                      ? 'var(--accent-vermilion)'
                      : 'var(--text-primary)',
                }}
              >
                {hoverProbe.extinction.toFixed(3)} km⁻¹
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Colorbar & contour legend */}
      <div className="rs-legend-bar">
        <div className="rs-colorbar-wrap">
          <span className="rs-mono">
            {fieldMode === 'rh_cloud'
              ? isZh
                ? 'RH + 云量'
                : 'RH + Cloud'
              : isZh
                ? '云量'
                : 'Cloud'}
          </span>
          <span className="rs-mono">0%</span>
          <span
            className={`rs-colorbar ${
              fieldMode === 'rh_cloud' ? 'rs-colorbar--rh' : 'rs-colorbar--cloud'
            }`}
          />
          <span className="rs-mono">100%</span>
        </div>

        <div className="rs-legend-items">
          {showIsotherms && (
            <>
              <span className="rs-legend-item rs-mono">
                <span
                  className="rs-legend-line"
                  style={{ borderColor: 'rgba(242, 237, 228, 0.85)' }}
                />
                0°C
              </span>
              <span className="rs-legend-item rs-mono">
                <span
                  className="rs-legend-line rs-legend-line--dashed"
                  style={{ borderColor: 'rgb(154, 212, 255)' }}
                />
                -20°C
              </span>
              <span className="rs-legend-item rs-mono">
                <span
                  className="rs-legend-line rs-legend-line--dotted"
                  style={{ borderColor: 'rgb(196, 226, 255)' }}
                />
                -40°C
              </span>
            </>
          )}
          {showAerosol && (
            <span className="rs-legend-item rs-mono">
              <span
                className="rs-legend-line"
                style={{ borderColor: 'var(--accent-vermilion)' }}
              />
              {isZh ? 'β=0.02 km⁻¹ (等效地平)' : 'β=0.02 km⁻¹ (Horizon)'}
            </span>
          )}
          {showSolarRays && (
            <span className="rs-legend-item">
              <span
                className="rs-legend-line"
                style={{ borderColor: activeHex }}
              />
              {isZh ? '抛物线太阳光线' : 'Parabolic Solar Ray'}
            </span>
          )}
        </div>
      </div>

      {/* Interactive Twilight Scrubber Footer */}
      <div className="rs-scrubber-footer">
        <button
          type="button"
          className="rs-play-btn"
          onClick={onTogglePlay}
          aria-label={
            isPlaying
              ? isZh
                ? '暂停光线演进动画'
                : 'Pause solar ray animation'
              : isZh
                ? '播放光线演进动画'
                : 'Play solar ray animation'
          }
          title={isPlaying ? (isZh ? '暂停' : 'Pause') : isZh ? '播放' : 'Play'}
        >
          {isPlaying ? <Pause size={15} /> : <Play size={15} style={{ marginLeft: 2 }} />}
        </button>

        <div className="rs-scrubber-track-wrap">
          <input
            type="range"
            className="rs-range-slider"
            min={timelineMin}
            max={timelineMax}
            step={1}
            value={clamp(selectedTwilightMin, timelineMin, timelineMax)}
            onChange={(e) => onSelectTwilightMin(Number(e.target.value))}
            aria-label={isZh ? '曙暮光时间滑块' : 'Twilight time scrubber'}
          />
          <div className="rs-scrubber-ticks">
            {scrubberTickLabels.map((lbl, idx) => (
              <span key={idx}>{lbl}</span>
            ))}
          </div>
        </div>

        <div className="rs-scrubber-readout">
          <span
            className="rs-swatch-orb"
            style={{ background: activeHex }}
            title={activeHex}
          />
          <span className="rs-readout-clock">{activeClock}</span>
          <span className="rs-readout-offset">{activeOffset}</span>
          <span
            className="rs-status-badge"
            style={{ color: getBrightnessClassColor(activeClass) }}
          >
            {getBrightnessClassLabel(activeClass, locale)}
          </span>
        </div>
      </div>
    </section>
  );
}

export default AtmosphericCrossSection;
