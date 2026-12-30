import { useEffect, useRef, useState } from 'preact/hooks';
import {
  geoDistance,
  geoGraticule10,
  geoInterpolate,
  geoNaturalEarth1,
  geoOrthographic,
  geoPath,
  type GeoPermissibleObjects,
  type GeoProjection,
} from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import countriesTopo from 'world-atlas/countries-110m.json';
import type { Airport, FlightMapProps, FlightPhase, GeoPoint } from '../types';
import './FlightMap.css';

/* Parse bundled offline TopoJSON strictly once at module load */
type TopoInput = Parameters<typeof feature>[0];
type TopoGeom = Parameters<typeof feature>[1];
type MeshInput = Parameters<typeof mesh>[0];
type MeshGeom = Parameters<typeof mesh>[1];

const topoObjects = countriesTopo.objects as unknown as {
  countries: TopoGeom & MeshGeom;
  land: TopoGeom;
};

const LAND_GEO = feature(
  countriesTopo as unknown as TopoInput,
  topoObjects.land
) as unknown as GeoPermissibleObjects;

const BORDERS_GEO = mesh(
  countriesTopo as unknown as MeshInput,
  topoObjects.countries,
  (a, b) => a !== b
) as unknown as GeoPermissibleObjects;

const GRATICULE_GEO = geoGraticule10() as GeoPermissibleObjects;
const SPHERE_GEO: GeoPermissibleObjects = { type: 'Sphere' };

const FRAME_INTERVAL_MS = 1000 / 30;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371;

const PALETTE = {
  ocean: '#0D0F12',
  oceanDeep: '#090B0E',
  oceanHorizon: '#13171F',
  land: '#181C23',
  coast: '#2B323E',
  border: '#242A34',
  graticule: '#1A1F28',
  rim: '#262C37',
  amber: '#F5C542',
  amberSoft: 'rgba(245, 197, 66, 0.34)',
  white: '#EAECEF',
  muted: '#8A93A2',
  runway: 'rgba(245, 197, 66, 0.65)',
  badgeBg: '#0D0F12',
  badgeBorder: '#262C37',
} as const;

const DEPARTURE_PHASES = new Set<FlightPhase>(['TAXI', 'TAKEOFF_CLIMB']);
const ARRIVAL_PHASES = new Set<FlightPhase>(['DESCENT', 'LANDING']);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Normalize longitude to [-180, 180] */
function normLon(lon: number): number {
  let l = ((lon + 180) % 360 + 360) % 360 - 180;
  if (l === -180 && lon > 0) l = 180;
  return l;
}

/** Compute a destination point given origin, bearing (deg), and angular distance (deg) */
function offsetGeoPoint(
  latDeg: number,
  lonDeg: number,
  bearingDeg: number,
  angularDeg: number
): [number, number] {
  const lat1 = latDeg * DEG2RAD;
  const lon1 = lonDeg * DEG2RAD;
  const brng = bearingDeg * DEG2RAD;
  const d = angularDeg * DEG2RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(d);
  const cosD = Math.cos(d);

  const lat2 = Math.asin(clamp(sinLat1 * cosD + cosLat1 * sinD * Math.cos(brng), -1, 1));
  const lon2 =
    lon1 + Math.atan2(Math.sin(brng) * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));

  return [normLon(lon2 * RAD2DEG), lat2 * RAD2DEG];
}

/** Build a sampled great-circle GeoJSON LineString between two lon/lat pairs */
function sampleGreatCircle(
  from: [number, number],
  to: [number, number],
  startT = 0,
  endT = 1,
  minSegments = 16
): GeoPermissibleObjects | null {
  if (endT <= startT) return null;
  const distRad = geoDistance(from, to);
  if (!Number.isFinite(distRad) || distRad < 1e-6) return null;

  const interp = geoInterpolate(from, to);
  const spanRad = distRad * (endT - startT);
  const segments = clamp(Math.ceil(spanRad * 48), minSegments, 96);
  const coords: Array<[number, number]> = [];
  for (let i = 0; i <= segments; i++) {
    const t = startT + (endT - startT) * (i / segments);
    const pt = interp(t);
    coords.push([pt[0], pt[1]]);
  }
  return {
    type: 'LineString',
    coordinates: coords,
  } as GeoPermissibleObjects;
}

/** Determine whether a lon/lat point is on the visible hemisphere of an orthographic projection */
function isVisibleOnGlobe(
  lonLat: [number, number],
  rotation: [number, number, number]
): boolean {
  const center: [number, number] = [-rotation[0], -rotation[1]];
  return geoDistance(lonLat, center) < Math.PI / 2 - 0.008;
}

/** Compute circular mean center for a list of airports */
function computeMeanCenter(airports: Airport[]): [number, number] {
  if (airports.length === 0) return [20, 20];
  let x = 0;
  let y = 0;
  let z = 0;
  for (const ap of airports) {
    const lat = ap.lat * DEG2RAD;
    const lon = ap.lon * DEG2RAD;
    const cosLat = Math.cos(lat);
    x += cosLat * Math.cos(lon);
    y += cosLat * Math.sin(lon);
    z += Math.sin(lat);
  }
  const len = Math.sqrt(x * x + y * y + z * z);
  if (len < 1e-6) return [airports[0].lon, airports[0].lat];
  return [
    Math.atan2(y, x) * RAD2DEG,
    Math.atan2(z, Math.sqrt(x * x + y * y)) * RAD2DEG,
  ];
}

/** Compute shortest target rotation delta for smooth longitude wrapping */
function shortestAngleDelta(from: number, to: number): number {
  let diff = ((to - from + 180) % 360 + 360) % 360 - 180;
  if (diff === -180 && to > from) diff = 180;
  return diff;
}

/** Draw crisp minimal directional aircraft glyph centered at (x, y), nose pointing right (0 rad) */
function drawAircraftGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRad: number,
  scale: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.scale(scale, scale);

  ctx.beginPath();
  // Nose -> starboard wing -> aft fuselage -> starboard tail -> tail tip -> port tail -> port wing
  ctx.moveTo(9.5, 0);
  ctx.lineTo(3.2, 1.3);
  ctx.lineTo(-2.6, 8.2);
  ctx.lineTo(-4.1, 8.2);
  ctx.lineTo(-1.1, 1.4);
  ctx.lineTo(-6.1, 1.1);
  ctx.lineTo(-8.2, 4.1);
  ctx.lineTo(-9.3, 4.1);
  ctx.lineTo(-8.0, 0.5);
  ctx.lineTo(-9.0, 0);
  ctx.lineTo(-8.0, -0.5);
  ctx.lineTo(-9.3, -4.1);
  ctx.lineTo(-8.2, -4.1);
  ctx.lineTo(-6.1, -1.1);
  ctx.lineTo(-1.1, -1.4);
  ctx.lineTo(-4.1, -8.2);
  ctx.lineTo(-2.6, -8.2);
  ctx.lineTo(3.2, -1.3);
  ctx.closePath();

  ctx.lineWidth = 1.4 / scale;
  ctx.strokeStyle = PALETTE.ocean;
  ctx.stroke();

  ctx.fillStyle = PALETTE.amber;
  ctx.fill();

  ctx.restore();
}

interface LabelBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

/** Draw an obsidian/amber IATA badge near a projected screen coordinate */
function drawAirportBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  code: string,
  accent: 'origin' | 'destination' | 'history',
  offsetSide: 'top' | 'bottom' | 'left' | 'right',
  compact: boolean,
  placedBoxes: LabelBox[]
): void {
  const fontSize = compact ? 9 : 10;
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace`;
  const textWidth = ctx.measureText(code).width;
  const padX = compact ? 4 : 5;
  const boxW = Math.ceil(textWidth + padX * 2);
  const boxH = compact ? 14 : 16;
  const gap = compact ? 6 : 8;

  let bx = x - boxW / 2;
  let by = y - gap - boxH;
  if (offsetSide === 'bottom') {
    by = y + gap;
  } else if (offsetSide === 'left') {
    bx = x - gap - boxW;
    by = y - boxH / 2;
  } else if (offsetSide === 'right') {
    bx = x + gap;
    by = y - boxH / 2;
  }

  const candidate: LabelBox = { x1: bx - 2, y1: by - 2, x2: bx + boxW + 2, y2: by + boxH + 2 };
  if (accent === 'history') {
    for (const existing of placedBoxes) {
      if (boxesOverlap(candidate, existing)) return;
    }
  }
  placedBoxes.push(candidate);

  ctx.save();
  ctx.fillStyle = PALETTE.badgeBg;
  ctx.strokeStyle = accent === 'destination' ? PALETTE.amber : PALETTE.badgeBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.rect(Math.round(bx) + 0.5, Math.round(by) + 0.5, boxW, boxH);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accent === 'destination' ? PALETTE.amber : PALETTE.white;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(code, bx + boxW / 2, by + boxH / 2 + 0.5);
  ctx.restore();
}

/** Draw departure or arrival runway alignment vector */
function drawRunwayVector(
  ctx: CanvasRenderingContext2D,
  projection: GeoProjection,
  airport: Airport,
  isArrival: boolean,
  rotation: [number, number, number] | null,
  compact: boolean
): void {
  const originLonLat: [number, number] = [airport.lon, airport.lat];
  if (rotation && !isVisibleOnGlobe(originLonLat, rotation)) return;

  const vectorBearing = isArrival ? airport.runway.reciprocalDeg : airport.runway.headingDeg;
  const endLonLat = offsetGeoPoint(airport.lat, airport.lon, vectorBearing, 2.4);

  const p0 = projection(originLonLat);
  const p1 = projection(endLonLat);
  if (!p0 || !p1) return;

  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const screenLen = Math.hypot(dx, dy);
  if (screenLen < 1) return;

  // Normalize visual length so the runway cue stays crisp across both short & world scales
  const targetLen = clamp(screenLen, compact ? 18 : 26, compact ? 30 : 44);
  const ux = dx / screenLen;
  const uy = dy / screenLen;
  const ex = p0[0] + ux * targetLen;
  const ey = p0[1] + uy * targetLen;

  ctx.save();
  ctx.strokeStyle = PALETTE.runway;
  ctx.lineWidth = 1.25;
  if (isArrival) {
    ctx.setLineDash([3, 3]);
  }
  ctx.beginPath();
  ctx.moveTo(p0[0], p0[1]);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  // Small perpendicular threshold tick
  ctx.setLineDash([]);
  const tx = -uy * 3.5;
  const ty = ux * 3.5;
  ctx.beginPath();
  ctx.moveTo(ex - tx, ey - ty);
  ctx.lineTo(ex + tx, ey + ty);
  ctx.stroke();

  if (!compact) {
    ctx.font = '500 8.5px ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace';
    ctx.fillStyle = PALETTE.amber;
    ctx.textAlign = ux >= 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    const rwyLabel = `RWY ${airport.runway.designator}`;
    ctx.fillText(rwyLabel, ex + ux * 5, ey + uy * 5);
  }
  ctx.restore();
}

export function FlightMap({
  origin,
  destination,
  telemetry = null,
  mode,
  onModeChange,
  compact = false,
  historyRoutes,
  interactive = true,
  className = '',
}: FlightMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  // Globe interactive camera state kept in refs to avoid React re-renders during drag
  const manualRef = useRef<boolean>(false);
  const rotationRef = useRef<[number, number, number]>([-20, -20, 0]);
  const zoomRef = useRef<number>(1);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startRot: [number, number, number];
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startRot: [0, 0, 0],
  });

  // Throttled 30 FPS RAF scheduler refs
  const rafIdRef = useRef<number | null>(null);
  const lastDrawTimeRef = useRef<number>(0);
  const recenterAnimRef = useRef<{
    active: boolean;
    startRot: [number, number, number];
    targetRot: [number, number, number];
    startZoom: number;
    targetZoom: number;
    startTime: number;
    durationMs: number;
  } | null>(null);

  const [isManual, setIsManual] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Latest props ref so RAF draw callback stays fresh with zero re-subscription churn
  const propsRef = useRef({ origin, destination, telemetry, mode, compact, historyRoutes });
  propsRef.current = { origin, destination, telemetry, mode, compact, historyRoutes };

  function computeAutoTarget(): { rotation: [number, number, number]; zoom: number } {
    const p = propsRef.current;
    if (p.telemetry) {
      return {
        rotation: [-p.telemetry.position.lon, -p.telemetry.position.lat, 0],
        zoom: computeRecommendedGlobeZoom(p.origin, p.destination, p.historyRoutes, p.compact),
      };
    }
    if (p.origin && p.destination) {
      const mid = geoInterpolate(
        [p.origin.lon, p.origin.lat],
        [p.destination.lon, p.destination.lat]
      )(0.5);
      return {
        rotation: [-mid[0], -mid[1], 0],
        zoom: computeRecommendedGlobeZoom(p.origin, p.destination, p.historyRoutes, p.compact),
      };
    }
    if (p.historyRoutes && p.historyRoutes.length > 0) {
      const unique: Airport[] = [];
      const seen = new Set<string>();
      for (const r of p.historyRoutes) {
        if (!seen.has(r.origin.iata)) {
          seen.add(r.origin.iata);
          unique.push(r.origin);
        }
        if (!seen.has(r.destination.iata)) {
          seen.add(r.destination.iata);
          unique.push(r.destination);
        }
      }
      const center = computeMeanCenter(unique);
      return { rotation: [-center[0], -center[1], 0], zoom: 1 };
    }
    return { rotation: [-20, -20, 0], zoom: 1 };
  }

  function computeRecommendedGlobeZoom(
    orig?: Airport,
    dest?: Airport,
    history?: FlightMapProps['historyRoutes'],
    isCompact?: boolean
  ): number {
    if (history && history.length > 0 && !(orig && dest)) return 1;
    if (!orig || !dest) return 1;
    const distRad = geoDistance([orig.lon, orig.lat], [dest.lon, dest.lat]);
    const distKm = distRad * EARTH_RADIUS_KM;
    if (distKm < 900) return isCompact ? 1.55 : 1.7;
    if (distKm < 2200) return isCompact ? 1.3 : 1.4;
    if (distKm < 4500) return 1.15;
    return 1;
  }

  function drawFrame(): void {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const p = propsRef.current;
    const isGlobe = p.mode === 'globe';
    const pad = p.compact ? 14 : 26;

    // 1. Background obsidian ocean
    ctx.fillStyle = PALETTE.ocean;
    ctx.fillRect(0, 0, width, height);

    let projection: GeoProjection;
    let globeRotation: [number, number, number] | null = null;

    if (isGlobe) {
      const baseRadius = Math.min(width, height) * (p.compact ? 0.44 : 0.42);
      const scale = baseRadius * clamp(zoomRef.current, 0.85, 4.5);
      const rot = rotationRef.current;
      globeRotation = rot;

      projection = geoOrthographic()
        .scale(scale)
        .translate([width / 2, height / 2])
        .rotate(rot)
        .clipAngle(90)
        .precision(0.5);
    } else {
      const natProj = geoNaturalEarth1().precision(0.5);
      const fitPadding: [[number, number], [number, number]] = [
        [pad, pad],
        [Math.max(pad + 1, width - pad), Math.max(pad + 1, height - pad)],
      ];

      const hasHistoryOnly = Boolean(p.historyRoutes && p.historyRoutes.length > 0 && !(p.origin && p.destination));
      if (hasHistoryOnly || (!p.origin && !p.destination)) {
        natProj.fitExtent(fitPadding, SPHERE_GEO);
      } else if (p.origin && p.destination) {
        const oPt: [number, number] = [p.origin.lon, p.origin.lat];
        const dPt: [number, number] = [p.destination.lon, p.destination.lat];
        const distRad = geoDistance(oPt, dPt);
        const marginDeg = clamp(distRad * RAD2DEG * 0.42, 8, 28);
        const points: Array<[number, number]> = [oPt, dPt];

        // Sample arc + directional margins so short routes still display crisp coastline context
        const interp = geoInterpolate(oPt, dPt);
        for (let i = 1; i < 12; i++) {
          const mp = interp(i / 12);
          points.push([mp[0], mp[1]]);
        }
        for (const base of [oPt, dPt]) {
          points.push([normLon(base[0] - marginDeg), clamp(base[1] - marginDeg * 0.65, -82, 82)]);
          points.push([normLon(base[0] + marginDeg), clamp(base[1] + marginDeg * 0.65, -82, 82)]);
          points.push([normLon(base[0] - marginDeg), clamp(base[1] + marginDeg * 0.65, -82, 82)]);
          points.push([normLon(base[0] + marginDeg), clamp(base[1] - marginDeg * 0.65, -82, 82)]);
        }

        const fitObj: GeoPermissibleObjects = {
          type: 'MultiPoint',
          coordinates: points,
        } as GeoPermissibleObjects;
        natProj.fitExtent(fitPadding, fitObj);
      } else {
        natProj.fitExtent(fitPadding, SPHERE_GEO);
      }

      projection = natProj;
    }

    const path = geoPath(projection, ctx);

    // 2. Sphere fill (subtle matte instrument disc on globe) + clipped map layers
    ctx.save();
    if (isGlobe) {
      const center = [width / 2, height / 2];
      const radius = projection.scale();
      ctx.beginPath();
      path(SPHERE_GEO);
      const discGrad = ctx.createRadialGradient(
        center[0] - radius * 0.25,
        center[1] - radius * 0.25,
        radius * 0.05,
        center[0],
        center[1],
        radius
      );
      discGrad.addColorStop(0, PALETTE.oceanHorizon);
      discGrad.addColorStop(0.7, PALETTE.ocean);
      discGrad.addColorStop(1, PALETTE.oceanDeep);
      ctx.fillStyle = discGrad;
      ctx.fill();
      ctx.clip();
    } else {
      ctx.beginPath();
      path(SPHERE_GEO);
      ctx.fillStyle = PALETTE.ocean;
      ctx.fill();
      ctx.clip();
    }

    // 3. Subtle graticule grid
    ctx.beginPath();
    path(GRATICULE_GEO);
    ctx.strokeStyle = PALETTE.graticule;
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // 4. Matte landmass fill (single pass — zero seams)
    ctx.beginPath();
    path(LAND_GEO);
    ctx.fillStyle = PALETTE.land;
    ctx.fill();

    // 5. Internal country borders
    ctx.beginPath();
    path(BORDERS_GEO);
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // 6. Crisp coastline outline
    ctx.beginPath();
    path(LAND_GEO);
    ctx.strokeStyle = PALETTE.coast;
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // 7. History routes (FlightLog mode)
    const placedBoxes: LabelBox[] = [];
    if (p.historyRoutes && p.historyRoutes.length > 0) {
      let maxCount = 1;
      for (const r of p.historyRoutes) {
        if ((r.count ?? 1) > maxCount) maxCount = r.count ?? 1;
      }

      const uniqueAirports = new Map<string, Airport>();
      for (const r of p.historyRoutes) {
        uniqueAirports.set(r.origin.iata, r.origin);
        uniqueAirports.set(r.destination.iata, r.destination);

        const arc = sampleGreatCircle(
          [r.origin.lon, r.origin.lat],
          [r.destination.lon, r.destination.lat],
          0,
          1,
          18
        );
        if (!arc) continue;

        const weight = clamp((r.count ?? 1) / maxCount, 0, 1);
        ctx.save();
        ctx.beginPath();
        path(arc);
        ctx.strokeStyle = `rgba(245, 197, 66, ${(0.28 + weight * 0.48).toFixed(2)})`;
        ctx.lineWidth = 1 + weight * 1.1;
        ctx.stroke();
        ctx.restore();
      }

      // Draw visited airport dots
      for (const ap of uniqueAirports.values()) {
        const lonLat: [number, number] = [ap.lon, ap.lat];
        if (globeRotation && !isVisibleOnGlobe(lonLat, globeRotation)) continue;
        const pt = projection(lonLat);
        if (!pt) continue;

        ctx.beginPath();
        ctx.arc(pt[0], pt[1], p.compact ? 2.2 : 3, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.amber;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = PALETTE.ocean;
        ctx.stroke();
      }

      // Draw non-overlapping IATA labels when not compact
      if (!p.compact && !(p.origin && p.destination)) {
        for (const ap of uniqueAirports.values()) {
          const lonLat: [number, number] = [ap.lon, ap.lat];
          if (globeRotation && !isVisibleOnGlobe(lonLat, globeRotation)) continue;
          const pt = projection(lonLat);
          if (!pt) continue;
          if (pt[0] < 16 || pt[0] > width - 16 || pt[1] < 16 || pt[1] > height - 16) continue;
          drawAirportBadge(ctx, pt[0], pt[1], ap.iata, 'history', 'top', p.compact, placedBoxes);
        }
      }
    }

    // 8. Active route geodesic arcs
    if (p.origin && p.destination) {
      const oLonLat: [number, number] = [p.origin.lon, p.origin.lat];
      const dLonLat: [number, number] = [p.destination.lon, p.destination.lat];
      const progress = p.telemetry ? clamp(p.telemetry.progress, 0, 1) : 0;

      // Remaining route arc (dashed muted slate)
      const remArc = sampleGreatCircle(oLonLat, dLonLat, p.telemetry ? progress : 0, 1, 20);
      if (remArc) {
        ctx.save();
        ctx.beginPath();
        path(remArc);
        ctx.strokeStyle = p.telemetry ? PALETTE.muted : 'rgba(245, 197, 66, 0.55)';
        ctx.lineWidth = p.compact ? 1.25 : 1.5;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.restore();
      }

      // Completed route arc (solid amber)
      if (p.telemetry && progress > 0.002) {
        const doneArc = sampleGreatCircle(oLonLat, dLonLat, 0, progress, 16);
        if (doneArc) {
          ctx.save();
          ctx.beginPath();
          path(doneArc);
          ctx.strokeStyle = PALETTE.amber;
          ctx.lineWidth = p.compact ? 1.75 : 2.25;
          ctx.stroke();
          ctx.restore();
        }
      }

      // Runway alignment vectors during departure/arrival phases
      if (p.telemetry && DEPARTURE_PHASES.has(p.telemetry.phase)) {
        drawRunwayVector(ctx, projection, p.origin, false, globeRotation, p.compact);
      }
      if (p.telemetry && ARRIVAL_PHASES.has(p.telemetry.phase)) {
        drawRunwayVector(ctx, projection, p.destination, true, globeRotation, p.compact);
      }
    }

    ctx.restore(); // End sphere clip

    // 9. Crisp hairline sphere rim for globe mode / subtle frame for flat mode
    if (isGlobe) {
      ctx.beginPath();
      path(SPHERE_GEO);
      ctx.strokeStyle = PALETTE.rim;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 10. Airport endpoint markers + badges (drawn above clip so labels stay crisp)
    if (p.origin && p.destination) {
      const oLonLat: [number, number] = [p.origin.lon, p.origin.lat];
      const dLonLat: [number, number] = [p.destination.lon, p.destination.lat];
      const oVis = !globeRotation || isVisibleOnGlobe(oLonLat, globeRotation);
      const dVis = !globeRotation || isVisibleOnGlobe(dLonLat, globeRotation);
      const oPt = oVis ? projection(oLonLat) : null;
      const dPt = dVis ? projection(dLonLat) : null;

      let oSide: 'top' | 'bottom' | 'left' | 'right' = 'top';
      let dSide: 'top' | 'bottom' | 'left' | 'right' = 'top';
      if (oPt && dPt) {
        const dx = dPt[0] - oPt[0];
        const dy = dPt[1] - oPt[1];
        if (Math.hypot(dx, dy) < 68) {
          if (dx >= 0) {
            oSide = 'left';
            dSide = 'right';
          } else {
            oSide = 'right';
            dSide = 'left';
          }
        } else if (Math.abs(dy) > Math.abs(dx)) {
          oSide = dy > 0 ? 'top' : 'bottom';
          dSide = dy > 0 ? 'bottom' : 'top';
        }
      }

      if (oPt) {
        ctx.beginPath();
        ctx.arc(oPt[0], oPt[1], p.compact ? 3 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.ocean;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = PALETTE.white;
        ctx.stroke();
        drawAirportBadge(ctx, oPt[0], oPt[1], p.origin.iata, 'origin', oSide, p.compact, placedBoxes);
      }

      if (dPt) {
        ctx.beginPath();
        ctx.arc(dPt[0], dPt[1], p.compact ? 3.2 : 4, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.amber;
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = PALETTE.ocean;
        ctx.stroke();
        drawAirportBadge(
          ctx,
          dPt[0],
          dPt[1],
          p.destination.iata,
          'destination',
          dSide,
          p.compact,
          placedBoxes
        );
      }
    }

    // 11. Directional aircraft icon aligned to local projected heading
    if (p.telemetry) {
      const pos: GeoPoint = p.telemetry.position;
      const curLonLat: [number, number] = [pos.lon, pos.lat];
      if (!globeRotation || isVisibleOnGlobe(curLonLat, globeRotation)) {
        const pt = projection(curLonLat);
        if (pt) {
          const aheadLonLat = offsetGeoPoint(pos.lat, pos.lon, p.telemetry.headingDeg, 0.7);
          const aheadPt = projection(aheadLonLat);
          let angleRad = (p.telemetry.headingDeg - 90) * DEG2RAD;
          if (aheadPt) {
            const dx = aheadPt[0] - pt[0];
            const dy = aheadPt[1] - pt[1];
            if (Math.hypot(dx, dy) > 0.01) {
              angleRad = Math.atan2(dy, dx);
            }
          }
          drawAircraftGlyph(ctx, pt[0], pt[1], angleRad, p.compact ? 0.92 : 1.15);
        }
      }
    }
  }

  function cancelScheduledDraw(): void {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }

  function scheduleDraw(): void {
    if (document.hidden) return;
    if (rafIdRef.current !== null) return;

    const tick = (now: number) => {
      rafIdRef.current = null;
      if (document.hidden) return;

      const anim = recenterAnimRef.current;
      const elapsedSinceLast = now - lastDrawTimeRef.current;
      if (elapsedSinceLast < FRAME_INTERVAL_MS && lastDrawTimeRef.current > 0) {
        rafIdRef.current = requestAnimationFrame(tick);
        return;
      }

      if (anim && anim.active) {
        const t = clamp((now - anim.startTime) / anim.durationMs, 0, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        rotationRef.current = [
          normLon(anim.startRot[0] + shortestAngleDelta(anim.startRot[0], anim.targetRot[0]) * eased),
          anim.startRot[1] + (anim.targetRot[1] - anim.startRot[1]) * eased,
          0,
        ];
        zoomRef.current = anim.startZoom + (anim.targetZoom - anim.startZoom) * eased;
        if (t >= 1) {
          recenterAnimRef.current = null;
          rotationRef.current = anim.targetRot;
          zoomRef.current = anim.targetZoom;
        }
      }

      lastDrawTimeRef.current = now;
      drawFrame();

      if (recenterAnimRef.current?.active) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  }

  // Resize observer + visibilitychange cleanup
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      sizeRef.current = { width: Math.floor(rect.width), height: Math.floor(rect.height) };
      if (!document.hidden) {
        drawFrame();
        lastDrawTimeRef.current = performance.now();
      }
    };

    updateSize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(el);
    } else {
      window.addEventListener('resize', updateSize);
    }

    const onVisibility = () => {
      if (document.hidden) {
        cancelScheduledDraw();
      } else {
        drawFrame();
        lastDrawTimeRef.current = performance.now();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelScheduledDraw();
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', updateSize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Re-center / redraw when props change
  useEffect(() => {
    if (mode === 'globe' && !manualRef.current && !recenterAnimRef.current?.active) {
      const target = computeAutoTarget();
      rotationRef.current = target.rotation;
      zoomRef.current = target.zoom;
    }
    scheduleDraw();
  }, [origin, destination, telemetry, mode, compact, historyRoutes]);

  // Reset manual flag when leaving globe mode
  useEffect(() => {
    if (mode !== 'globe') {
      dragRef.current.active = false;
      recenterAnimRef.current = null;
      setIsDragging(false);
    }
  }, [mode]);

  const handleRecenter = () => {
    manualRef.current = false;
    setIsManual(false);
    const target = computeAutoTarget();
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (reduceMotion || document.hidden) {
      recenterAnimRef.current = null;
      rotationRef.current = target.rotation;
      zoomRef.current = target.zoom;
      scheduleDraw();
      return;
    }

    recenterAnimRef.current = {
      active: true,
      startRot: [...rotationRef.current] as [number, number, number],
      targetRot: target.rotation,
      startZoom: zoomRef.current,
      targetZoom: target.zoom,
      startTime: performance.now(),
      durationMs: 360,
    };
    scheduleDraw();
  };

  const handlePointerDown = (e: PointerEvent) => {
    if (!interactive || mode !== 'globe' || e.button !== 0) return;
    recenterAnimRef.current = null;
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startRot: [...rotationRef.current] as [number, number, number],
    };
    setIsDragging(true);
    try {
      (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic events
    }
  };

  const handlePointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!manualRef.current && Math.hypot(dx, dy) > 2) {
      manualRef.current = true;
      setIsManual(true);
    }

    const sensitivity = 0.28 / clamp(zoomRef.current, 0.85, 4.5);
    const nextLon = normLon(drag.startRot[0] + dx * sensitivity);
    const nextLat = clamp(drag.startRot[1] - dy * sensitivity, -85, 85);
    rotationRef.current = [nextLon, nextLat, 0];
    scheduleDraw();
  };

  const endDrag = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    drag.active = false;
    setIsDragging(false);
    try {
      (e.currentTarget as HTMLCanvasElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleWheel = (e: WheelEvent) => {
    if (!interactive || mode !== 'globe') return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.92 : 1.09;
    const nextZoom = clamp(zoomRef.current * factor, 0.85, 4.5);
    if (Math.abs(nextZoom - zoomRef.current) > 0.001) {
      zoomRef.current = nextZoom;
      if (!manualRef.current) {
        manualRef.current = true;
        setIsManual(true);
      }
      scheduleDraw();
    }
  };

  const captionText = telemetry
    ? `${telemetry.position.lat >= 0 ? telemetry.position.lat.toFixed(1) + 'N' : Math.abs(telemetry.position.lat).toFixed(1) + 'S'}  ${telemetry.position.lon >= 0 ? telemetry.position.lon.toFixed(1) + 'E' : Math.abs(telemetry.position.lon).toFixed(1) + 'W'}`
    : mode === 'globe'
      ? 'ORTHOGRAPHIC'
      : 'NATURAL EARTH';

  const rootClasses = [
    'ff-map',
    `ff-map--${mode}`,
    compact ? 'ff-map--compact' : '',
    interactive ? 'ff-map--interactive' : '',
    isDragging ? 'ff-map--dragging' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={containerRef} class={rootClasses}>
      <canvas
        ref={canvasRef}
        class="ff-map__canvas"
        aria-label={
          origin && destination
            ? `Flight route map from ${origin.iata} to ${destination.iata}`
            : 'World flight map'
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={handleWheel}
      />

      {onModeChange && (
        <div class="ff-map__controls" role="group" aria-label="Map projection">
          <div class="ff-map__toggle">
            <button
              type="button"
              class={`ff-map__toggle-btn ${mode === 'globe' ? 'ff-map__toggle-btn--active' : ''}`}
              aria-pressed={mode === 'globe'}
              onClick={() => onModeChange('globe')}
            >
              GLOBE
            </button>
            <button
              type="button"
              class={`ff-map__toggle-btn ${mode === 'flat' ? 'ff-map__toggle-btn--active' : ''}`}
              aria-pressed={mode === 'flat'}
              onClick={() => onModeChange('flat')}
            >
              2D
            </button>
          </div>
        </div>
      )}

      {!compact && (
        <div class="ff-map__caption">
          <span class="ff-map__caption-dot" aria-hidden="true" />
          <span>{captionText}</span>
        </div>
      )}

      {mode === 'globe' && isManual && interactive && (
        <button
          type="button"
          class="ff-map__recenter"
          onClick={handleRecenter}
          aria-label="Re-center globe on active flight"
        >
          RE-CENTER
        </button>
      )}
    </div>
  );
}
