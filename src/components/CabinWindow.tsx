import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  Aircraft,
  CabinWindowProps,
  FlightPhase,
  FlightTelemetry,
  TimeOfDayMode,
} from '../types';
import './CabinWindow.css';

const MAX_DPR = 1.25; // Sharp rendering on Intel UHD Graphics without VRAM bloat
const ECO_STATIC_INTERVAL_MS = 15_000; // 15s solar progression during CRUISE/BOARDING/ARRIVED (~0% CPU)
const ECO_DYNAMIC_INTERVAL_MS = 1000 / 12; // ~83ms (12 FPS) during dynamic phases in Eco Mode
const SMOOTH_BOARDING_INTERVAL_MS = 1000 / 4; // 250ms (4 FPS) in Smooth Mode
const SMOOTH_CRUISE_INTERVAL_MS = 1000 / 20; // 50ms (20 FPS) in Smooth Mode
const SMOOTH_DYNAMIC_INTERVAL_MS = 1000 / 24; // ~41.7ms (24 FPS) in Smooth Mode

function isStaticEcoPhase(phase: FlightPhase): boolean {
  return phase === 'CRUISE' || phase === 'BOARDING' || phase === 'ARRIVED';
}

function getFrameIntervalMs(phase: FlightPhase, ecoMode: boolean): number {
  if (ecoMode) {
    return isStaticEcoPhase(phase) ? ECO_STATIC_INTERVAL_MS : ECO_DYNAMIC_INTERVAL_MS;
  }
  if (phase === 'BOARDING' || phase === 'ARRIVED') return SMOOTH_BOARDING_INTERVAL_MS;
  if (phase === 'CRUISE') return SMOOTH_CRUISE_INTERVAL_MS;
  return SMOOTH_DYNAMIC_INTERVAL_MS;
}

interface OffscreenCache {
  canvas: HTMLCanvasElement;
  key: string;
}

function getLocalSolarHour(lon: number): number {
  const now = new Date();
  const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60;
  return (((utcHours + lon / 15) % 24) + 24) % 24;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function rgbStr(c: [number, number, number], alpha = 1): string {
  const r = Math.round(c[0]);
  const g = Math.round(c[1]);
  const b = Math.round(c[2]);
  return alpha >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): string {
  return rgbStr(lerpRgb(a, b, t));
}

function wrap01(v: number): number {
  return ((v % 1) + 1) % 1;
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatPhase(phase: FlightPhase): string {
  switch (phase) {
    case 'BOARDING':
      return 'BOARDING';
    case 'TAXI':
      return 'TAXI';
    case 'TAKEOFF_CLIMB':
      return 'CLIMB';
    case 'CRUISE':
      return 'CRUISE';
    case 'DESCENT':
      return 'DESCENT';
    case 'LANDING':
      return 'LANDING';
    case 'ARRIVED':
      return 'ARRIVED';
  }
}

/* -------------------------------------------------------------------------- */
/* Deterministic module-level scene tables (zero GC allocations per frame)    */
/* -------------------------------------------------------------------------- */

function seeded(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface StarDef {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  phase: number;
  speed: number;
}

interface CloudPuff {
  x: number;
  y: number;
  w: number;
  h: number;
  layer: 0 | 1 | 2;
  shade: number;
}

interface TerminalBay {
  x: number; // start in 0..1 repeating airport apron strip
  w: number; // normalized width
  hFactor: number; // height multiplier relative to base terminal height
  hasJetBridge: boolean;
  isGateHouse: boolean;
  upperRows: number;
  cols: number;
  litMask: number; // bitmask for warm gate window variation
}

interface HangarSpec {
  x: number;
  w: number;
  hFactor: number;
  arched: boolean;
}

interface GseVehicle {
  x: number; // normalized position in 0..1 wrapping strip
  kind: 'tug' | 'fuel' | 'baggage';
  lane: 0 | 1; // 0 = near terminal apron, 1 = closer service road
  speedFactor: number; // 0 = stationary, >0 = driving steadily during taxi
  beaconPhase: number;
}

interface RunwaySign {
  label: string;
  pos: number; // 0..1 fraction along active runway length
}

const STARS: StarDef[] = (() => {
  const rnd = seeded(4207);
  const out: StarDef[] = [];
  for (let i = 0; i < 72; i++) {
    out.push({
      x: rnd(),
      y: rnd() * 0.64,
      r: rnd() > 0.86 ? 1.5 : rnd() > 0.44 ? 1.1 : 0.75,
      baseAlpha: 0.25 + rnd() * 0.65,
      phase: rnd() * Math.PI * 2,
      speed: 0.75 + rnd() * 1.85,
    });
  }
  return out;
})();

const CLOUDS: CloudPuff[] = (() => {
  const rnd = seeded(1911);
  const out: CloudPuff[] = [];
  for (let layer = 0 as 0 | 1 | 2; layer <= 2; layer = (layer + 1) as 0 | 1 | 2) {
    const count = layer === 0 ? 11 : layer === 1 ? 10 : 8;
    for (let i = 0; i < count; i++) {
      out.push({
        x: i / count + (rnd() - 0.5) * (0.65 / count),
        y:
          layer === 0
            ? rnd() * 0.24
            : layer === 1
              ? 0.16 + rnd() * 0.34
              : 0.44 + rnd() * 0.44,
        w:
          layer === 0
            ? 0.19 + rnd() * 0.14
            : layer === 1
              ? 0.23 + rnd() * 0.18
              : 0.3 + rnd() * 0.22,
        h:
          layer === 0
            ? 0.048 + rnd() * 0.028
            : layer === 1
              ? 0.068 + rnd() * 0.042
              : 0.095 + rnd() * 0.055,
        layer,
        shade: 0.87 + rnd() * 0.13,
      });
    }
  }
  return out;
})();

const HANGARS: HangarSpec[] = (() => {
  const rnd = seeded(3017);
  const out: HangarSpec[] = [];
  let cursor = 0.02;
  while (cursor < 0.94) {
    const w = 0.09 + rnd() * 0.08;
    if (rnd() > 0.32) {
      out.push({
        x: cursor,
        w,
        hFactor: 0.65 + rnd() * 0.5,
        arched: rnd() > 0.45,
      });
    }
    cursor += w + 0.04 + rnd() * 0.07;
  }
  return out;
})();

const TERMINAL_BAYS: TerminalBay[] = (() => {
  const rnd = seeded(5519);
  const out: TerminalBay[] = [];
  let cursor = 0.04;
  let idx = 0;
  while (cursor < 0.9) {
    const isGap = idx === 3 || idx === 7;
    if (isGap) {
      cursor += 0.08;
      idx++;
      continue;
    }
    const w = idx % 3 === 0 ? 0.13 : 0.095 + rnd() * 0.025;
    out.push({
      x: cursor,
      w,
      hFactor: idx % 3 === 0 ? 1.2 : 0.95 + rnd() * 0.14,
      hasJetBridge: idx % 2 === 0,
      isGateHouse: idx % 3 === 0,
      upperRows: idx % 3 === 0 ? 2 : 1,
      cols: Math.max(4, Math.round(w * 64)),
      litMask: Math.floor(rnd() * 65535),
    });
    cursor += w + 0.004;
    idx++;
  }
  return out;
})();

const GSE_VEHICLES: GseVehicle[] = [
  { x: 0.16, kind: 'tug', lane: 1, speedFactor: 0.0, beaconPhase: 0.4 },
  { x: 0.39, kind: 'fuel', lane: 0, speedFactor: 0.18, beaconPhase: 1.9 },
  { x: 0.62, kind: 'baggage', lane: 1, speedFactor: 0.28, beaconPhase: 3.3 },
  { x: 0.86, kind: 'tug', lane: 0, speedFactor: 0.12, beaconPhase: 4.8 },
];

const TAXI_EDGE_COUNT = 16;
const TAXI_CENTER_COUNT = 12;
const HOLD_SHORT_POSITIONS = [0.24, 0.74];
const RUNWAY_SIGNS: RunwaySign[] = [
  { label: '8', pos: 0.2 },
  { label: '6', pos: 0.42 },
  { label: '4', pos: 0.64 },
  { label: '2', pos: 0.86 },
];

/* -------------------------------------------------------------------------- */
/* Matte aviation sky & airport surface palettes                              */
/* -------------------------------------------------------------------------- */

interface SkyPalette {
  zenith: [number, number, number];
  mid: [number, number, number];
  horizon: [number, number, number];
  ground: [number, number, number];
  tarmacTop: [number, number, number];
  tarmacBottom: [number, number, number];
  seamRgb: [number, number, number];
  terminalBody: [number, number, number];
  terminalTrim: [number, number, number];
  hangarBody: [number, number, number];
  windowGlow: [number, number, number];
  windowGlowAlpha: number;
  lightBoost: number; // 0.35 in bright day -> 1.0 at night
  cloudTop: [number, number, number];
  cloudBase: [number, number, number];
  sunAlpha: number;
  sunColor: [number, number, number];
  sunY: number;
  moonAlpha: number;
  starAlpha: number;
  wingLight: [number, number, number];
  wingMid: [number, number, number];
  wingDark: [number, number, number];
  edgeTint: [number, number, number];
}

const SKY_PRESETS: Record<Exclude<TimeOfDayMode, 'auto'>, SkyPalette> = {
  dawn: {
    zenith: [22, 34, 58],
    mid: [58, 76, 108],
    horizon: [198, 146, 114],
    ground: [28, 30, 38],
    tarmacTop: [34, 36, 44],
    tarmacBottom: [18, 20, 26],
    seamRgb: [56, 58, 68],
    terminalBody: [28, 32, 42],
    terminalTrim: [78, 72, 76],
    hangarBody: [36, 38, 48],
    windowGlow: [244, 198, 128],
    windowGlowAlpha: 0.72,
    lightBoost: 0.78,
    cloudTop: [192, 160, 142],
    cloudBase: [56, 62, 78],
    sunAlpha: 0.82,
    sunColor: [244, 194, 134],
    sunY: -0.05,
    moonAlpha: 0.0,
    starAlpha: 0.22,
    wingLight: [164, 152, 146],
    wingMid: [96, 98, 108],
    wingDark: [44, 48, 58],
    edgeTint: [232, 184, 142],
  },
  day: {
    zenith: [38, 66, 108],
    mid: [82, 120, 164],
    horizon: [168, 188, 206],
    ground: [56, 66, 74],
    tarmacTop: [72, 78, 86],
    tarmacBottom: [46, 50, 56],
    seamRgb: [98, 104, 114],
    terminalBody: [54, 62, 74],
    terminalTrim: [120, 132, 148],
    hangarBody: [76, 84, 96],
    windowGlow: [204, 218, 232],
    windowGlowAlpha: 0.42,
    lightBoost: 0.42,
    cloudTop: [218, 224, 232],
    cloudBase: [118, 130, 148],
    sunAlpha: 0.68,
    sunColor: [248, 242, 224],
    sunY: -0.34,
    moonAlpha: 0.0,
    starAlpha: 0.0,
    wingLight: [204, 210, 218],
    wingMid: [134, 142, 154],
    wingDark: [64, 72, 84],
    edgeTint: [236, 240, 246],
  },
  golden: {
    zenith: [28, 42, 72],
    mid: [86, 88, 110],
    horizon: [212, 148, 92],
    ground: [32, 30, 34],
    tarmacTop: [40, 38, 42],
    tarmacBottom: [20, 19, 24],
    seamRgb: [68, 62, 62],
    terminalBody: [30, 30, 38],
    terminalTrim: [94, 78, 68],
    hangarBody: [42, 38, 44],
    windowGlow: [245, 197, 106],
    windowGlowAlpha: 0.78,
    lightBoost: 0.76,
    cloudTop: [214, 168, 128],
    cloudBase: [68, 64, 78],
    sunAlpha: 0.9,
    sunColor: [245, 197, 66],
    sunY: -0.06,
    moonAlpha: 0.0,
    starAlpha: 0.14,
    wingLight: [188, 164, 138],
    wingMid: [108, 100, 102],
    wingDark: [48, 46, 54],
    edgeTint: [242, 196, 122],
  },
  night: {
    zenith: [7, 10, 16],
    mid: [14, 20, 32],
    horizon: [26, 34, 48],
    ground: [11, 13, 18],
    tarmacTop: [18, 21, 28],
    tarmacBottom: [9, 11, 15],
    seamRgb: [32, 37, 46],
    terminalBody: [14, 17, 24],
    terminalTrim: [38, 44, 56],
    hangarBody: [18, 22, 30],
    windowGlow: [245, 197, 102],
    windowGlowAlpha: 0.88,
    lightBoost: 1.0,
    cloudTop: [34, 42, 56],
    cloudBase: [12, 15, 22],
    sunAlpha: 0.0,
    sunColor: [245, 197, 66],
    sunY: 0.2,
    moonAlpha: 0.85,
    starAlpha: 0.94,
    wingLight: [72, 80, 94],
    wingMid: [38, 43, 52],
    wingDark: [18, 21, 26],
    edgeTint: [102, 114, 134],
  },
};

function blendPalettes(a: SkyPalette, b: SkyPalette, t: number): SkyPalette {
  return {
    zenith: lerpRgb(a.zenith, b.zenith, t),
    mid: lerpRgb(a.mid, b.mid, t),
    horizon: lerpRgb(a.horizon, b.horizon, t),
    ground: lerpRgb(a.ground, b.ground, t),
    tarmacTop: lerpRgb(a.tarmacTop, b.tarmacTop, t),
    tarmacBottom: lerpRgb(a.tarmacBottom, b.tarmacBottom, t),
    seamRgb: lerpRgb(a.seamRgb, b.seamRgb, t),
    terminalBody: lerpRgb(a.terminalBody, b.terminalBody, t),
    terminalTrim: lerpRgb(a.terminalTrim, b.terminalTrim, t),
    hangarBody: lerpRgb(a.hangarBody, b.hangarBody, t),
    windowGlow: lerpRgb(a.windowGlow, b.windowGlow, t),
    windowGlowAlpha: lerp(a.windowGlowAlpha, b.windowGlowAlpha, t),
    lightBoost: lerp(a.lightBoost, b.lightBoost, t),
    cloudTop: lerpRgb(a.cloudTop, b.cloudTop, t),
    cloudBase: lerpRgb(a.cloudBase, b.cloudBase, t),
    sunAlpha: lerp(a.sunAlpha, b.sunAlpha, t),
    sunColor: lerpRgb(a.sunColor, b.sunColor, t),
    sunY: lerp(a.sunY, b.sunY, t),
    moonAlpha: lerp(a.moonAlpha, b.moonAlpha, t),
    starAlpha: lerp(a.starAlpha, b.starAlpha, t),
    wingLight: lerpRgb(a.wingLight, b.wingLight, t),
    wingMid: lerpRgb(a.wingMid, b.wingMid, t),
    wingDark: lerpRgb(a.wingDark, b.wingDark, t),
    edgeTint: lerpRgb(a.edgeTint, b.edgeTint, t),
  };
}

function resolveSkyPalette(
  mode: TimeOfDayMode,
  localHour: number,
  altitudeFt: number,
  isSupersonic?: boolean
): SkyPalette {
  let base: SkyPalette;
  if (mode !== 'auto') {
    base = SKY_PRESETS[mode];
  } else {
    if (localHour >= 5 && localHour < 7) {
      base = blendPalettes(SKY_PRESETS.night, SKY_PRESETS.dawn, (localHour - 5) / 2);
    } else if (localHour >= 7 && localHour < 9) {
      base = blendPalettes(SKY_PRESETS.dawn, SKY_PRESETS.day, (localHour - 7) / 2);
    } else if (localHour >= 9 && localHour < 16.5) {
      base = SKY_PRESETS.day;
    } else if (localHour >= 16.5 && localHour < 18.5) {
      base = blendPalettes(SKY_PRESETS.day, SKY_PRESETS.golden, (localHour - 16.5) / 2);
    } else if (localHour >= 18.5 && localHour < 20.5) {
      base = blendPalettes(SKY_PRESETS.golden, SKY_PRESETS.night, (localHour - 18.5) / 2);
    } else {
      base = SKY_PRESETS.night;
    }
  }

  // Stratosphere darkening at high cruise altitudes (FL400–FL600 / Concorde)
  const altRatio = clamp(altitudeFt / (isSupersonic ? 60000 : 43000), 0, 1);
  if (altRatio < 0.25) return base;
  const darkAmt = (altRatio - 0.25) * (isSupersonic ? 0.58 : 0.28);
  return {
    ...base,
    zenith: lerpRgb(base.zenith, [5, 8, 14], darkAmt),
    mid: lerpRgb(base.mid, [16, 26, 46], darkAmt * 0.52),
    starAlpha: clamp(base.starAlpha + (isSupersonic ? altRatio * 0.48 : altRatio * 0.16), 0, 1),
  };
}

/* -------------------------------------------------------------------------- */
/* Crisp zero-shadowBlur aviation point light helper                          */
/* -------------------------------------------------------------------------- */

function drawLightDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: [number, number, number],
  alpha: number,
  haloScale = 2.6
): void {
  if (alpha < 0.03) return;
  if (haloScale > 1) {
    ctx.beginPath();
    ctx.arc(x, y, r * haloScale, 0, Math.PI * 2);
    ctx.fillStyle = rgbStr(color, alpha * 0.24);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = rgbStr(color, alpha);
  ctx.fill();
}

function drawSoftHaloLight(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  coreR: number,
  haloR: number,
  color: [number, number, number],
  alpha: number
): void {
  if (alpha < 0.02) return;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, haloR);
  grad.addColorStop(0, rgbStr(color, alpha * 0.58));
  grad.addColorStop(0.32, rgbStr(color, alpha * 0.22));
  grad.addColorStop(1, rgbStr(color, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, haloR, 0, Math.PI * 2);
  ctx.fill();

  if (coreR > 0) {
    ctx.beginPath();
    ctx.arc(x, y, coreR, 0, Math.PI * 2);
    ctx.fillStyle = rgbStr(color, clamp(alpha * 1.1, 0, 1));
    ctx.fill();
  }
}

function drawDistantCruiseTraffic(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  sky: SkyPalette,
  clockSec: number,
  cloudDensity: number,
  routeSeed: number
): void {
  const cycleSec = 76;
  const activeSec = 48;
  const phaseSec = ((clockSec + routeSeed * 19.3) % cycleSec + cycleSec) % cycleSec;
  if (phaseSec > activeSec) return;

  const t = phaseSec / activeSec; // 0..1 across the sky
  const cycleIdx = Math.floor((clockSec + routeSeed * 19.3) / cycleSec);
  const dir = 1; // Scroll left-to-right to match starboard window view (nose to the left)
  const laneRand = (((cycleIdx * 73 + routeSeed * 17) % 100) + 100) % 100 / 100;

  const startX = -w * 0.1;
  const endX = w * 1.1;
  const startY = horizonY * lerp(0.28, 0.54, laneRand);
  const endY = startY + lerp(-h * 0.04, h * 0.035, 1 - laneRand);

  const px = lerp(startX, endX, t);
  const py = lerp(startY, endY, t);

  // Fade gently near entry/exit and soften slightly under heavy overcast
  const edgeFade = smoothstep(0.0, 0.12, t) * (1 - smoothstep(0.88, 1.0, t));
  const weatherAtten = 1 - cloudDensity * 0.38;
  const vis = edgeFade * weatherAtten;
  if (vis < 0.03) return;

  // Pale high-altitude contrail filament trailing behind the aircraft
  const trailSpan = 0.24;
  const tailT = Math.max(0, t - trailSpan);
  const tx = lerp(startX, endX, tailT);
  const ty = lerp(startY, endY, tailT);
  const contrailColor = lerpRgb(sky.cloudTop, [232, 236, 242], 0.55);
  const trailAlpha = (0.14 + (1 - sky.starAlpha * 0.55) * 0.18) * vis;

  const trailGrad = ctx.createLinearGradient(tx, ty, px, py);
  trailGrad.addColorStop(0, rgbStr(contrailColor, 0));
  trailGrad.addColorStop(0.55, rgbStr(contrailColor, trailAlpha * 0.45));
  trailGrad.addColorStop(1, rgbStr(contrailColor, trailAlpha));

  ctx.save();
  ctx.strokeStyle = trailGrad;
  ctx.lineWidth = Math.max(1, h * 0.003);
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(px, py);
  ctx.stroke();

  // Tiny distant fuselage/headlight speck
  const navColor: [number, number, number] = dir > 0 ? [61, 166, 107] : [217, 72, 72];
  drawSoftHaloLight(ctx, px, py, 0.85, 3.2, navColor, 0.68 * vis);

  // Faint periodic strobe blink on distant crossing aircraft
  const strobePhase = ((clockSec * 1.0 + laneRand * 2.1) % 2.2 + 2.2) % 2.2;
  if (strobePhase < 0.14) {
    drawSoftHaloLight(ctx, px - dir * 1.2, py, 1.05, 5.2, [234, 238, 244], 0.72 * vis);
  }
  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Airport scenery primitives (terminal, ATC tower, GSE, lights, runway)      */
/* -------------------------------------------------------------------------- */

function drawControlTower(
  ctx: CanvasRenderingContext2D,
  x: number,
  horizonY: number,
  scale: number,
  sky: SkyPalette,
  simTimeSec: number,
  sceneAlpha: number
): void {
  const towerH = 66 * scale;
  const baseY = horizonY + 2 * scale;
  const topY = baseY - towerH;

  ctx.save();
  ctx.globalAlpha = sceneAlpha;

  // Tapered concrete shaft
  ctx.beginPath();
  ctx.moveTo(x - 6.5 * scale, baseY);
  ctx.lineTo(x - 4 * scale, topY + 14 * scale);
  ctx.lineTo(x + 4 * scale, topY + 14 * scale);
  ctx.lineTo(x + 6.5 * scale, baseY);
  ctx.closePath();
  ctx.fillStyle = rgbStr(sky.terminalBody);
  ctx.fill();

  // Horizontal shaft structural band
  ctx.fillStyle = rgbStr(sky.terminalTrim, 0.7);
  ctx.fillRect(x - 4.8 * scale, topY + 26 * scale, 9.6 * scale, 1.5 * scale);

  // Flared cab collar + catwalk
  ctx.beginPath();
  ctx.moveTo(x - 6.5 * scale, topY + 15 * scale);
  ctx.lineTo(x - 10.5 * scale, topY + 9 * scale);
  ctx.lineTo(x + 10.5 * scale, topY + 9 * scale);
  ctx.lineTo(x + 6.5 * scale, topY + 15 * scale);
  ctx.closePath();
  ctx.fillStyle = rgbStr(sky.terminalTrim);
  ctx.fill();

  // Slanted glass observation cab
  ctx.beginPath();
  ctx.moveTo(x - 9.5 * scale, topY + 9 * scale);
  ctx.lineTo(x - 12 * scale, topY);
  ctx.lineTo(x + 12 * scale, topY);
  ctx.lineTo(x + 9.5 * scale, topY + 9 * scale);
  ctx.closePath();
  ctx.fillStyle = rgbStr(sky.windowGlow, clamp(0.28 + sky.windowGlowAlpha * 0.55, 0.28, 0.88));
  ctx.fill();

  // Cab window mullions
  ctx.strokeStyle = rgbStr(sky.terminalBody, 0.9);
  ctx.lineWidth = Math.max(0.8, 1.1 * scale);
  for (const mx of [-5.5, 0, 5.5]) {
    ctx.beginPath();
    ctx.moveTo(x + mx * 0.85 * scale, topY + 9 * scale);
    ctx.lineTo(x + mx * 1.1 * scale, topY);
    ctx.stroke();
  }

  // Flat cab roof & radome mast
  ctx.fillStyle = rgbStr(sky.terminalBody);
  ctx.fillRect(x - 13 * scale, topY - 3 * scale, 26 * scale, 3.2 * scale);
  ctx.fillRect(x - 0.8 * scale, topY - 12 * scale, 1.6 * scale, 9 * scale);

  // Obstruction red beacon at mast tip
  const beaconPulse = 0.45 + 0.55 * (Math.sin(simTimeSec * 2.1) > 0.25 ? 1 : 0.15);
  drawLightDot(ctx, x, topY - 12.5 * scale, Math.max(1.2, 1.7 * scale), [217, 83, 79], beaconPulse * sky.lightBoost, 2.5);

  // Smoothly rotating white/green airport aerodrome beacon sweep
  const rotAngle = simTimeSec * 1.35;
  const sweepDir = Math.sin(rotAngle); // -1..1 apparent sweep
  const isGreenFace = Math.cos(rotAngle) < 0;
  const beaconColor: [number, number, number] = isGreenFace ? [76, 175, 125] : [234, 238, 244];
  const beamY = topY - 7.5 * scale;
  const beamLen = (48 + Math.abs(sweepDir) * 32) * scale;
  const beamSpread = 7 * scale;
  const beamAlpha = (0.08 + 0.16 * Math.abs(sweepDir)) * sky.lightBoost;

  if (Math.abs(sweepDir) > 0.08) {
    const sign = sweepDir >= 0 ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(x, beamY);
    ctx.lineTo(x + sign * beamLen, beamY - beamSpread);
    ctx.lineTo(x + sign * beamLen, beamY + beamSpread * 0.4);
    ctx.closePath();
    ctx.fillStyle = rgbStr(beaconColor, beamAlpha);
    ctx.fill();
  }
  drawLightDot(ctx, x, beamY, Math.max(1.2, 1.8 * scale), beaconColor, (0.45 + 0.5 * Math.abs(sweepDir)) * sky.lightBoost, 2.8);

  ctx.restore();
}

function drawTerminalAndJetBridges(
  ctx: CanvasRenderingContext2D,
  w: number,
  horizonY: number,
  scroll: number,
  sky: SkyPalette,
  sceneAlpha: number,
  isParkedAtGate: boolean
): void {
  const stripW = w * 1.85;
  const baseH = clamp(w * 0.056, 20, 44);
  const apronLineY = horizonY + baseH * 0.08;

  ctx.save();
  ctx.globalAlpha = sceneAlpha;

  for (let i = 0; i < TERMINAL_BAYS.length; i++) {
    const bay = TERMINAL_BAYS[i];
    const bw = bay.w * stripW;
    const bh = baseH * bay.hFactor;
    const drawX = (wrap01(bay.x + scroll) - 0.18) * stripW;
    if (drawX + bw < -40 || drawX > w + 40) continue;

    const by = apronLineY - bh;

    // Main architectural silhouette
    ctx.fillStyle = rgbStr(sky.terminalBody);
    ctx.fillRect(drawX, by, bw, bh + 3);

    // Overhanging matte roof fascia
    ctx.fillStyle = rgbStr(sky.terminalTrim);
    ctx.fillRect(drawX - 2, by - 2.5, bw + 4, 3.2);
    if (bay.isGateHouse) {
      // Clerestory mechanical deck
      ctx.fillStyle = rgbStr(sky.terminalBody);
      ctx.fillRect(drawX + bw * 0.18, by - 7.5, bw * 0.64, 5.5);
      ctx.fillStyle = rgbStr(sky.terminalTrim);
      ctx.fillRect(drawX + bw * 0.16, by - 8.5, bw * 0.68, 1.8);
    }

    // Warm departure-hall & gate window rows
    const padX = Math.max(3, bw * 0.07);
    const usableW = bw - padX * 2;
    const cellW = usableW / bay.cols;
    const winW = Math.max(2, cellW * 0.66);

    for (let row = 0; row < bay.upperRows; row++) {
      const winH = bay.upperRows === 2 ? bh * 0.2 : bh * 0.34;
      const wy = by + bh * (row === 0 ? 0.22 : 0.56);
      for (let c = 0; c < bay.cols; c++) {
        const isLit = ((bay.litMask >> ((c + row * 5) % 15)) & 1) === 1 || row === 0;
        const a = isLit ? sky.windowGlowAlpha * (row === 0 ? 0.95 : 0.72) : sky.windowGlowAlpha * 0.2;
        ctx.fillStyle = rgbStr(sky.windowGlow, a);
        ctx.fillRect(drawX + padX + c * cellW, wy, winW, winH);
      }
    }

    // Ground-level apron floodlight bar beneath soffit
    if (sky.lightBoost > 0.5) {
      ctx.fillStyle = rgbStr([245, 224, 174], (sky.lightBoost - 0.35) * 0.4);
      ctx.fillRect(drawX + padX, apronLineY - 2.5, usableW, 1.4);
    }

    // Articulated jet bridge silhouette
    if (bay.hasJetBridge) {
      const jbAnchorX = drawX + bw * 0.52;
      const jbAnchorY = by + bh * 0.54;
      const isHeroGate = isParkedAtGate && jbAnchorX > w * 0.06 && jbAnchorX < w * 0.56;
      const reachX = isHeroGate ? -bw * 0.85 : -bw * 0.36;
      const reachY = isHeroGate ? bh * 0.72 : bh * 0.42;

      // Support stanchion pier
      ctx.fillStyle = rgbStr(sky.terminalTrim, 0.85);
      ctx.fillRect(
        jbAnchorX + reachX * 0.65 - 1.5,
        jbAnchorY + reachY * 0.65,
        3,
        apronLineY + reachY * 0.28 - (jbAnchorY + reachY * 0.65)
      );

      // Enclosed passenger loading bridge tunnel
      ctx.beginPath();
      ctx.moveTo(jbAnchorX, jbAnchorY);
      ctx.lineTo(jbAnchorX + reachX, jbAnchorY + reachY);
      ctx.lineTo(jbAnchorX + reachX, jbAnchorY + reachY + (isHeroGate ? 9 : 6));
      ctx.lineTo(jbAnchorX, jbAnchorY + (isHeroGate ? 8 : 5.5));
      ctx.closePath();
      ctx.fillStyle = rgbStr(sky.terminalTrim);
      ctx.fill();
      ctx.strokeStyle = rgbStr(sky.terminalBody, 0.9);
      ctx.lineWidth = 0.8;
      ctx.stroke();

      // Small corridor window strip along jet bridge
      if (sky.windowGlowAlpha > 0.3) {
        ctx.beginPath();
        ctx.moveTo(jbAnchorX + reachX * 0.14, jbAnchorY + reachY * 0.14 + 2.5);
        ctx.lineTo(jbAnchorX + reachX * 0.84, jbAnchorY + reachY * 0.84 + 2.5);
        ctx.strokeStyle = rgbStr(sky.windowGlow, sky.windowGlowAlpha * 0.65);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawGseVehicles(
  ctx: CanvasRenderingContext2D,
  w: number,
  horizonY: number,
  groundH: number,
  scroll: number,
  simTimeSec: number,
  isMoving: boolean,
  sky: SkyPalette,
  sceneAlpha: number
): void {
  const bodyColor = rgbStr(lerpRgb(sky.terminalBody, [18, 22, 28], 0.35));
  const trimColor = rgbStr(lerpRgb(sky.terminalTrim, [160, 168, 178], 0.25));
  const beaconAmber: [number, number, number] = [245, 178, 52];

  ctx.save();
  ctx.globalAlpha = sceneAlpha;

  for (let i = 0; i < GSE_VEHICLES.length; i++) {
    const v = GSE_VEHICLES[i];
    const laneOffset = isMoving ? simTimeSec * v.speedFactor * 0.05 : 0;
    const parallax = v.lane === 0 ? 1.15 : 1.55;
    const nx = wrap01(v.x + scroll * parallax + laneOffset);
    const vx = (nx - 0.1) * (w * 1.25);
    if (vx < -70 || vx > w + 70) continue;

    const vy = horizonY + groundH * (v.lane === 0 ? 0.14 : 0.24);
    const s = (v.lane === 0 ? 0.8 : 1.05) * clamp(w / 520, 0.72, 1.25);

    ctx.fillStyle = bodyColor;
    if (v.kind === 'tug') {
      // Low-profile pushback tug
      ctx.fillRect(vx, vy - 5.5 * s, 18 * s, 5.5 * s);
      ctx.fillRect(vx + 5 * s, vy - 9 * s, 7 * s, 3.8 * s);
      ctx.fillStyle = trimColor;
      ctx.fillRect(vx + 1 * s, vy - 3.5 * s, 3.5 * s, 1.4 * s);
      // Tiny amber roof beacon
      const flash = Math.sin(simTimeSec * 4.2 + v.beaconPhase) > 0.25 ? 0.95 : 0.18;
      drawLightDot(ctx, vx + 8.5 * s, vy - 10 * s, Math.max(1.1, 1.4 * s), beaconAmber, flash * sky.lightBoost, 2.4);
    } else if (v.kind === 'fuel') {
      // Airport tanker truck
      ctx.fillRect(vx, vy - 9.5 * s, 24 * s, 7.5 * s); // cylindrical tank body
      ctx.fillRect(vx + 25 * s, vy - 8 * s, 8 * s, 6 * s); // cab
      ctx.fillStyle = trimColor;
      ctx.fillRect(vx + 2 * s, vy - 6.5 * s, 20 * s, 1.3 * s);
      // Wheels
      ctx.fillStyle = '#090b0f';
      for (const wx of [4, 9, 20, 29]) {
        ctx.beginPath();
        ctx.arc(vx + wx * s, vy - 1.5 * s, 2.1 * s, 0, Math.PI * 2);
        ctx.fill();
      }
      const flash = Math.sin(simTimeSec * 3.8 + v.beaconPhase) > 0.35 ? 0.92 : 0.15;
      drawLightDot(ctx, vx + 28 * s, vy - 9.2 * s, Math.max(1.1, 1.3 * s), beaconAmber, flash * sky.lightBoost, 2.4);
    } else {
      // Baggage cart train (tractor + 2 covered carts)
      ctx.fillRect(vx, vy - 6.5 * s, 10 * s, 5 * s); // tractor
      ctx.fillRect(vx + 13 * s, vy - 8.5 * s, 13 * s, 6.8 * s); // cart 1
      ctx.fillRect(vx + 29 * s, vy - 8.5 * s, 13 * s, 6.8 * s); // cart 2
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = Math.max(0.8, 1 * s);
      ctx.beginPath();
      ctx.moveTo(vx + 10 * s, vy - 3 * s);
      ctx.lineTo(vx + 13 * s, vy - 3 * s);
      ctx.moveTo(vx + 26 * s, vy - 3 * s);
      ctx.lineTo(vx + 29 * s, vy - 3 * s);
      ctx.stroke();
      const flash = Math.sin(simTimeSec * 4.5 + v.beaconPhase) > 0.3 ? 0.92 : 0.16;
      drawLightDot(ctx, vx + 5 * s, vy - 7.8 * s, Math.max(1.1, 1.3 * s), beaconAmber, flash * sky.lightBoost, 2.3);
    }
  }

  ctx.restore();
}

function drawTarmacAndTaxiway(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  scroll: number,
  simTimeSec: number,
  sky: SkyPalette,
  sceneAlpha: number,
  showWigWag: boolean
): void {
  const groundH = Math.max(1, h - horizonY);
  const vpY = horizonY;

  ctx.save();
  ctx.globalAlpha = sceneAlpha;

  // Matte tarmac/apron surface gradient
  const tarmacGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  tarmacGrad.addColorStop(0, rgbStr(sky.tarmacTop));
  tarmacGrad.addColorStop(1, rgbStr(sky.tarmacBottom));
  ctx.fillStyle = tarmacGrad;
  ctx.fillRect(0, horizonY, w, groundH);

  // Subtle concrete apron seam lines scrolling left-to-right in perspective
  const seamStep = 0.085;
  const seamShift = wrap01(scroll * 1.9);
  ctx.strokeStyle = rgbStr(sky.seamRgb, 0.38);
  ctx.lineWidth = 1;
  for (let i = -2; i < 15; i++) {
    const u = (i * seamStep + seamShift * seamStep) * 1.35;
    const topX = w * 0.5 + (u - 0.5) * w * 0.85;
    const botX = w * 0.5 + (u - 0.5) * w * 1.75;
    ctx.beginPath();
    ctx.moveTo(topX, vpY + 2);
    ctx.lineTo(botX, h);
    ctx.stroke();
  }

  // Horizontal slab expansion joints
  for (const frac of [0.16, 0.34, 0.56, 0.82]) {
    const sy = horizonY + groundH * frac;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(w, sy);
    ctx.strokeStyle = rgbStr(sky.seamRgb, 0.22 + frac * 0.14);
    ctx.lineWidth = 0.85;
    ctx.stroke();
  }

  // Painted yellow taxiway edge & centerline markings
  const taxiEdgeY = horizonY + groundH * 0.28;
  const taxiCenterY = horizonY + groundH * 0.54;
  const taxiNearY = horizonY + groundH * 0.84;

  // Far taxiway edge line (muted yellow)
  ctx.strokeStyle = rgbStr([224, 182, 68], 0.55);
  ctx.lineWidth = Math.max(1.2, groundH * 0.011);
  ctx.beginPath();
  ctx.moveTo(0, taxiEdgeY);
  ctx.lineTo(w, taxiEdgeY);
  ctx.stroke();

  // Prominent yellow taxiway centerline
  ctx.strokeStyle = rgbStr([236, 192, 68], 0.78);
  ctx.lineWidth = Math.max(2, groundH * 0.02);
  ctx.beginPath();
  ctx.moveTo(0, taxiCenterY);
  ctx.lineTo(w, taxiCenterY);
  ctx.stroke();

  // Subtle lead-in curved guide marks crossing apron
  const leadShift = wrap01(scroll * 1.2);
  ctx.strokeStyle = rgbStr([224, 182, 68], 0.36);
  ctx.lineWidth = Math.max(1.2, groundH * 0.012);
  for (let i = 0; i < 3; i++) {
    const lx = (wrap01(i * 0.36 + 0.18 + leadShift) - 0.1) * (w * 1.25);
    ctx.beginPath();
    ctx.moveTo(lx + w * 0.08, horizonY + groundH * 0.14);
    ctx.quadraticCurveTo(lx + w * 0.02, taxiEdgeY, lx - w * 0.03, taxiCenterY);
    ctx.stroke();
  }

  // Blue taxiway edge lights (far & near edge)
  const blueColor: [number, number, number] = [74, 148, 238];
  const greenColor: [number, number, number] = [72, 204, 126];
  const edgeShift = wrap01(scroll * 1.55);
  for (let i = 0; i < TAXI_EDGE_COUNT; i++) {
    const nx = wrap01(i / TAXI_EDGE_COUNT + edgeShift);
    const lx = (nx - 0.06) * (w * 1.14);
    if (lx < -10 || lx > w + 10) continue;
    drawLightDot(ctx, lx, taxiEdgeY - 1.5, Math.max(1.5, groundH * 0.011), blueColor, 0.9 * sky.lightBoost, 2.8);
  }

  // Green taxiway centerline lights embedded in tarmac
  const centerShift = wrap01(scroll * 2.1);
  for (let i = 0; i < TAXI_CENTER_COUNT; i++) {
    const nx = wrap01(i / TAXI_CENTER_COUNT + centerShift);
    const lx = (nx - 0.06) * (w * 1.14);
    if (lx < -10 || lx > w + 10) continue;
    drawLightDot(ctx, lx, taxiCenterY, Math.max(1.8, groundH * 0.013), greenColor, 0.92 * sky.lightBoost, 2.5);
  }

  // Near edge subtle blue markers
  const nearShift = wrap01(scroll * 2.9);
  for (let i = 0; i < 8; i++) {
    const nx = wrap01(i / 8 + nearShift);
    const lx = (nx - 0.06) * (w * 1.14);
    if (lx < -10 || lx > w + 10) continue;
    drawLightDot(ctx, lx, taxiNearY, Math.max(2.1, groundH * 0.015), blueColor, 0.85 * sky.lightBoost, 2.8);
  }

  // Flashing amber hold-short wig-wag bars at taxiway/runway intersections
  if (showWigWag) {
    const amberColor: [number, number, number] = [245, 178, 52];
    const wigOnA = Math.sin(simTimeSec * 6.0) >= 0;
    const holdShift = wrap01(scroll * 1.8);
    for (let i = 0; i < HOLD_SHORT_POSITIONS.length; i++) {
      const hx = (wrap01(HOLD_SHORT_POSITIONS[i] + holdShift) - 0.08) * (w * 1.2);
      if (hx < -32 || hx > w + 32) continue;

      // Painted double solid + dashed yellow hold-short line on tarmac
      ctx.strokeStyle = rgbStr([240, 196, 72], 0.72);
      ctx.lineWidth = Math.max(1.4, groundH * 0.011);
      ctx.beginPath();
      ctx.moveTo(hx - 14, taxiEdgeY + 3);
      ctx.lineTo(hx - 24, taxiNearY - 2);
      ctx.moveTo(hx - 9, taxiEdgeY + 3);
      ctx.lineTo(hx - 19, taxiNearY - 2);
      ctx.stroke();

      // Runway guard light pedestal (wig-wag dual alternating amber lamps)
      const py = taxiEdgeY + 4;
      ctx.fillStyle = '#14171d';
      ctx.fillRect(hx - 6, py - 9, 12, 9);
      ctx.fillStyle = rgbStr([245, 197, 66], 0.6);
      ctx.fillRect(hx - 6, py - 2, 12, 2);

      drawLightDot(
        ctx,
        hx - 3,
        py - 5.5,
        2.1,
        amberColor,
        (wigOnA ? 1.0 : 0.16) * sky.lightBoost,
        3.0
      );
      drawLightDot(
        ctx,
        hx + 3,
        py - 5.5,
        2.1,
        amberColor,
        (!wigOnA ? 1.0 : 0.16) * sky.lightBoost,
        3.0
      );
    }
  }

  ctx.restore();
}

function drawActiveRunway(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  scroll: number,
  rollFraction: number, // 0..1 progress along runway (for threshold piano keys & distance signs)
  sky: SkyPalette,
  sceneAlpha: number,
  tiltRad: number
): void {
  const groundH = Math.max(1, h - horizonY);

  ctx.save();
  ctx.globalAlpha = sceneAlpha;
  if (Math.abs(tiltRad) > 0.001) {
    ctx.translate(w * 0.5, horizonY);
    ctx.rotate(tiltRad);
    ctx.translate(-w * 0.5, -horizonY);
  }

  // Dark grooved runway asphalt & shoulder
  const rwyGrad = ctx.createLinearGradient(0, horizonY, 0, h + 40);
  rwyGrad.addColorStop(0, rgbStr(sky.tarmacTop));
  rwyGrad.addColorStop(0.22, rgbStr(lerpRgb(sky.tarmacTop, [14, 16, 20], 0.45)));
  rwyGrad.addColorStop(1, rgbStr(lerpRgb(sky.tarmacBottom, [10, 12, 15], 0.4)));
  ctx.fillStyle = rwyGrad;
  ctx.fillRect(-w * 0.15, horizonY, w * 1.3, groundH + 80);

  // Subtle grass / shoulder edge strip above far runway edge
  const farEdgeY = horizonY + groundH * 0.18;
  const centerY = horizonY + groundH * 0.52;
  const nearEdgeY = horizonY + groundH * 0.88;

  // White solid runway edge lines
  ctx.strokeStyle = rgbStr([228, 232, 238], 0.72);
  ctx.lineWidth = Math.max(1.6, groundH * 0.015);
  ctx.beginPath();
  ctx.moveTo(-w * 0.15, farEdgeY);
  ctx.lineTo(w * 1.15, farEdgeY);
  ctx.stroke();

  ctx.lineWidth = Math.max(2.2, groundH * 0.02);
  ctx.beginPath();
  ctx.moveTo(-w * 0.15, nearEdgeY);
  ctx.lineTo(w * 1.15, nearEdgeY);
  ctx.stroke();

  // Threshold piano keys (scroll left-to-right as aircraft rolls forward toward nose-left)
  const keyShift = (0.62 + rollFraction * 2.2) * w;
  if (keyShift > -w * 0.45 && keyShift < w * 1.45) {
    ctx.fillStyle = rgbStr([232, 236, 240], 0.82);
    const keyCount = 6;
    const bandH = nearEdgeY - farEdgeY;
    for (let k = 0; k < keyCount; k++) {
      const ky = farEdgeY + (k + 0.3) * (bandH / keyCount);
      ctx.fillRect(keyShift, ky, Math.max(26, w * 0.09), Math.max(3, bandH * 0.085));
    }
    // Aiming point blocks downrange (to the left of piano keys)
    const aimX = keyShift - Math.max(48, w * 0.2);
    ctx.fillRect(aimX, farEdgeY + bandH * 0.16, Math.max(28, w * 0.1), bandH * 0.14);
    ctx.fillRect(aimX, nearEdgeY - bandH * 0.3, Math.max(28, w * 0.1), bandH * 0.14);
  }

  // Dashed white runway centerline scrolling left-to-right
  const dashPeriod = w * 0.19;
  const dashShift = (scroll * w * 3.8) % dashPeriod;
  ctx.fillStyle = rgbStr([234, 238, 244], 0.85);
  const dashH = Math.max(2.5, groundH * 0.022);
  for (let x = -dashPeriod; x < w + dashPeriod; x += dashPeriod) {
    ctx.fillRect(x + dashShift, centerY - dashH * 0.5, dashPeriod * 0.52, dashH);
  }

  // White runway edge & centerline lights scrolling left-to-right
  const whiteCore: [number, number, number] = [242, 245, 248];
  const rwyLightCount = 14;
  const edgeLightShift = wrap01(scroll * 3.2);
  for (let i = 0; i < rwyLightCount; i++) {
    const lx = (wrap01(i / rwyLightCount + edgeLightShift) - 0.06) * (w * 1.16);
    if (lx < -12 || lx > w + 12) continue;
    drawLightDot(ctx, lx, farEdgeY - 1, Math.max(1.5, groundH * 0.012), whiteCore, 0.92 * sky.lightBoost, 2.7);
    drawLightDot(ctx, lx, centerY, Math.max(1.6, groundH * 0.012), whiteCore, 0.82 * sky.lightBoost, 2.3);
    drawLightDot(ctx, lx, nearEdgeY + 1, Math.max(2.0, groundH * 0.015), whiteCore, 0.95 * sky.lightBoost, 2.8);
  }

  // Black-with-white distance-remaining signboards ('8', '6', '4', '2') scrolling left-to-right
  const signH = clamp(groundH * 0.125, 13, 22);
  const signW = signH * 0.95;
  ctx.font = `600 ${Math.round(signH * 0.66)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < RUNWAY_SIGNS.length; i++) {
    const s = RUNWAY_SIGNS[i];
    const rel = rollFraction - s.pos;
    // Enter from left and pass cleanly to right in order 8 -> 6 -> 4 -> 2
    const sx = w * 0.5 + rel * w * 2.8;
    if (sx < -signW * 2 || sx > w + signW * 2) continue;

    const sy = farEdgeY - signH - 3;
    // Mounting legs
    ctx.fillStyle = '#15181e';
    ctx.fillRect(sx - signW * 0.3, farEdgeY - 4, 2, 5);
    ctx.fillRect(sx + signW * 0.3 - 2, farEdgeY - 4, 2, 5);
    // Matte black signboard with hairline frame
    ctx.fillStyle = '#0c0e12';
    ctx.fillRect(sx - signW * 0.5, sy, signW, signH);
    ctx.strokeStyle = rgbStr([224, 228, 234], 0.55);
    ctx.lineWidth = 0.85;
    ctx.strokeRect(sx - signW * 0.5, sy, signW, signH);
    // Crisp white distance numeral
    ctx.fillStyle = '#eaecef';
    ctx.fillText(s.label, sx, sy + signH * 0.53);
  }

  ctx.restore();
}

function drawApproachAndPapi(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  progressToTouchdown: number, // 0 (far) .. 1 (threshold)
  simTimeSec: number,
  sky: SkyPalette,
  sceneAlpha: number
): void {
  const groundH = Math.max(1, h - horizonY);
  const vpX = w * 0.5;
  const runwayY = horizonY + groundH * lerp(0.06, 0.34, clamp(progressToTouchdown, 0, 1));
  const runwaySpan = w * lerp(0.09, 0.58, clamp(progressToTouchdown, 0, 1));
  const whiteCol: [number, number, number] = [242, 245, 248];
  const redCol: [number, number, number] = [224, 72, 66];

  ctx.save();
  ctx.globalAlpha = sceneAlpha;

  // Distant airfield dark strip beneath horizon
  ctx.fillStyle = rgbStr(lerpRgb(sky.tarmacTop, [10, 12, 16], 0.35), 0.78);
  ctx.fillRect(0, horizonY, w, groundH);

  // Subtle approach runway slab perspective trapezoid
  ctx.beginPath();
  ctx.moveTo(vpX - runwaySpan * 0.42, runwayY - groundH * 0.04);
  ctx.lineTo(vpX + runwaySpan * 0.42, runwayY - groundH * 0.04);
  ctx.lineTo(vpX + runwaySpan * 0.78, runwayY + groundH * 0.16);
  ctx.lineTo(vpX - runwaySpan * 0.78, runwayY + groundH * 0.16);
  ctx.closePath();
  ctx.fillStyle = rgbStr(lerpRgb(sky.tarmacBottom, [18, 22, 28], 0.3), 0.9);
  ctx.fill();

  // Approach light crossbars leading toward threshold
  const bars = 6;
  const flasherIdx = Math.floor((simTimeSec * 4.5) % bars);
  for (let i = 0; i < bars; i++) {
    const d = (i + 1) / (bars + 1);
    const by = lerp(runwayY + groundH * 0.18, h * 0.92, d * d);
    const spread = lerp(runwaySpan * 0.25, runwaySpan * 0.72, d);
    const dotR = lerp(1.1, 2.3, d);
    drawLightDot(ctx, vpX - spread, by, dotR, whiteCol, 0.58 * sky.lightBoost, 2.4);
    drawLightDot(ctx, vpX + spread, by, dotR, whiteCol, 0.58 * sky.lightBoost, 2.4);
    // Sequenced approach flasher strobe ("rabbit")
    const isFlasher = i === bars - 1 - flasherIdx;
    drawLightDot(
      ctx,
      vpX,
      by,
      isFlasher ? dotR * 1.45 : dotR * 0.95,
      whiteCol,
      (isFlasher ? 1.0 : 0.42) * sky.lightBoost,
      isFlasher ? 3.2 : 2.1
    );
  }

  // Green threshold bar across runway entry
  const threshY = runwayY + groundH * 0.14;
  for (let k = -4; k <= 4; k++) {
    const kx = vpX + (k / 4) * runwaySpan * 0.52;
    drawLightDot(ctx, kx, threshY, Math.max(1.2, lerp(1.2, 2.2, progressToTouchdown)), [76, 198, 126], 0.9 * sky.lightBoost, 2.2);
  }

  // 4-light red/white PAPI glideslope indicator left of runway (clamped inside bezel safe zone)
  // Authentic glideslope cue: 2 white / 2 red on path; shifts slightly high early or low right before flare
  const whiteLights = progressToTouchdown < 0.25 ? 3 : progressToTouchdown > 0.85 ? 1 : 2;
  const papiGap = clamp(runwaySpan * 0.055, 4.5, 9);
  const papiX = Math.max(w * 0.12 + 3 * papiGap, vpX - Math.min(runwaySpan * 0.72, w * 0.34));
  const papiY = runwayY + groundH * 0.06;
  const papiR = Math.max(1.5, lerp(1.6, 2.7, progressToTouchdown));

  for (let p = 0; p < 4; p++) {
    const isWhite = p < whiteLights;
    drawLightDot(
      ctx,
      papiX - (3 - p) * papiGap,
      papiY,
      papiR,
      isWhite ? whiteCol : redCol,
      0.95 * clamp(sky.lightBoost + 0.15, 0.55, 1),
      2.8
    );
  }

  ctx.restore();
}

function drawDistantHangars(
  ctx: CanvasRenderingContext2D,
  w: number,
  horizonY: number,
  scroll: number,
  sky: SkyPalette,
  sceneAlpha: number
): void {
  const stripW = w * 1.9;
  const baseH = clamp(w * 0.036, 12, 26);

  ctx.save();
  ctx.globalAlpha = sceneAlpha * 0.82;
  ctx.fillStyle = rgbStr(sky.hangarBody);

  for (let i = 0; i < HANGARS.length; i++) {
    const hg = HANGARS[i];
    const hw = hg.w * stripW;
    const hh = baseH * hg.hFactor;
    const hx = (wrap01(hg.x + scroll * 0.45) - 0.15) * stripW;
    if (hx + hw < -30 || hx > w + 30) continue;

    if (hg.arched) {
      ctx.beginPath();
      ctx.moveTo(hx, horizonY + 2);
      ctx.lineTo(hx, horizonY - hh * 0.55);
      ctx.quadraticCurveTo(hx + hw * 0.5, horizonY - hh * 1.25, hx + hw, horizonY - hh * 0.55);
      ctx.lineTo(hx + hw, horizonY + 2);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(hx, horizonY - hh, hw, hh + 2);
    }
  }

  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* 14-Aircraft Wing & Engine Silhouette Renderer                              */
/* -------------------------------------------------------------------------- */

interface WingSpec {
  winglet: 'sharklet' | 'split-scimitar' | 'raked' | 'blended' | 'fence' | 'straight' | 'delta';
  isHighStraight: boolean;
  isDelta: boolean;
  isBizjet: boolean;
  engineMode: 'none' | 'single' | 'dual' | 'turboprop';
  chevronNacelle: boolean;
  nacelleScaleDiv: number;
  chordBoost: number; // subtle chord fullness (A380, B747, A321XLR)
  flexFactor: number; // aerodynamic upward flex strength
  tipXFrac: number;
  tipYFrac: number;
  turbopropStyle?: 'atr' | 'dash8';
}

function getWingSpec(aircraft: Aircraft): WingSpec {
  const id = aircraft.id;
  const style = aircraft.wingletStyle;
  const isQuad = aircraft.engineCount === 4 && aircraft.engineType !== 'supersonic';

  if (id === 'concorde' || style === 'delta' || aircraft.engineType === 'supersonic') {
    return {
      winglet: 'delta',
      isHighStraight: false,
      isDelta: true,
      isBizjet: false,
      engineMode: 'none',
      chevronNacelle: false,
      nacelleScaleDiv: 320,
      chordBoost: 1.0,
      flexFactor: 0.15,
      tipXFrac: 0.87,
      tipYFrac: 0.61,
    };
  }
  if (id === 'atr72-600' || id === 'dash8-400' || style === 'straight' || aircraft.engineType === 'turboprop') {
    const isDash8 = id === 'dash8-400';
    return {
      winglet: 'straight',
      isHighStraight: true,
      isDelta: false,
      isBizjet: false,
      engineMode: 'turboprop',
      chevronNacelle: false,
      nacelleScaleDiv: isDash8 ? 275 : 290,
      chordBoost: isDash8 ? 0.92 : 1.0,
      flexFactor: 0.25,
      tipXFrac: isDash8 ? 0.84 : 0.82,
      tipYFrac: isDash8 ? 0.37 : 0.38,
      turbopropStyle: isDash8 ? 'dash8' : 'atr',
    };
  }
  if (id === 'g650er' || id === 'g650' || id === 'citation-longitude' || aircraft.engineType === 'bizjet') {
    const isLong = id === 'citation-longitude';
    return {
      winglet: 'blended',
      isHighStraight: false,
      isDelta: false,
      isBizjet: true,
      engineMode: 'none', // Aft fuselage engines — clean wing!
      chevronNacelle: false,
      nacelleScaleDiv: 320,
      chordBoost: isLong ? 0.9 : 0.96,
      flexFactor: 0.48,
      tipXFrac: isLong ? 0.79 : 0.82,
      tipYFrac: isLong ? 0.565 : 0.55,
    };
  }
  if (id === 'a380-800' || (style === 'fence' && isQuad)) {
    return {
      winglet: 'fence',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'dual',
      chevronNacelle: false,
      nacelleScaleDiv: 325,
      chordBoost: 1.24,
      flexFactor: 0.75,
      tipXFrac: 0.84,
      tipYFrac: 0.535,
    };
  }
  if (id === 'b747-8' || isQuad) {
    return {
      winglet: 'raked',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'dual',
      chevronNacelle: true,
      nacelleScaleDiv: 335,
      chordBoost: 1.12,
      flexFactor: 0.7,
      tipXFrac: 0.86,
      tipYFrac: 0.545,
    };
  }
  if (id === 'b737-max8' || style === 'split-scimitar') {
    return {
      winglet: 'split-scimitar',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: true,
      nacelleScaleDiv: 320,
      chordBoost: 1.0,
      flexFactor: 0.42,
      tipXFrac: 0.79,
      tipYFrac: 0.56,
    };
  }
  if (id === 'b787-9') {
    return {
      winglet: 'raked',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: true,
      nacelleScaleDiv: 305,
      chordBoost: 1.04,
      flexFactor: 1.35, // signature 787 graceful wing flex
      tipXFrac: 0.86,
      tipYFrac: 0.525,
    };
  }
  if (id === 'b777-300er') {
    return {
      winglet: 'raked',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: true,
      nacelleScaleDiv: 278, // massive GE90 nacelle
      chordBoost: 1.12,
      flexFactor: 0.95,
      tipXFrac: 0.86,
      tipYFrac: 0.535,
    };
  }
  if (id === 'a350-900') {
    return {
      winglet: 'blended',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: false,
      nacelleScaleDiv: 300,
      chordBoost: 1.08,
      flexFactor: 1.05,
      tipXFrac: 0.82,
      tipYFrac: 0.54,
    };
  }
  if (id === 'e195-e2') {
    return {
      winglet: 'raked',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: false,
      nacelleScaleDiv: 345, // sleek regional geared turbofan
      chordBoost: 0.88,
      flexFactor: 0.5,
      tipXFrac: 0.83,
      tipYFrac: 0.555,
    };
  }
  if (id === 'a321xlr') {
    return {
      winglet: 'sharklet',
      isHighStraight: false,
      isDelta: false,
      isBizjet: false,
      engineMode: 'single',
      chevronNacelle: false,
      nacelleScaleDiv: 312,
      chordBoost: 1.06,
      flexFactor: 0.48,
      tipXFrac: 0.8,
      tipYFrac: 0.555,
    };
  }
  // Default / a320neo
  return {
    winglet: 'sharklet',
    isHighStraight: false,
    isDelta: false,
    isBizjet: false,
    engineMode: 'single',
    chevronNacelle: false,
    nacelleScaleDiv: 320,
    chordBoost: 1.0,
    flexFactor: 0.45,
    tipXFrac: 0.79,
    tipYFrac: 0.56,
  };
}

function drawEngineNacelle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette,
  chevron: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Pylon strut joining wing underside to nacelle
  ctx.beginPath();
  ctx.moveTo(-4, -18);
  ctx.lineTo(14, -16);
  ctx.lineTo(18, -2);
  ctx.lineTo(-2, -2);
  ctx.closePath();
  ctx.fillStyle = lerpColor(sky.wingDark, [14, 16, 20], 0.35);
  ctx.fill();

  // Main cylindrical nacelle cowling
  ctx.beginPath();
  ctx.moveTo(-26, -4);
  ctx.quadraticCurveTo(0, -8, 24, -4);
  if (chevron) {
    ctx.lineTo(29, -1.5);
    ctx.lineTo(25, 2.5);
    ctx.lineTo(31, 6.2);
    ctx.lineTo(25, 10);
    ctx.lineTo(28, 13.5);
    ctx.lineTo(23, 16.2);
  } else {
    ctx.lineTo(31, 4);
    ctx.lineTo(25, 16);
  }
  ctx.quadraticCurveTo(0, 20, -24, 15);
  ctx.quadraticCurveTo(-30, 6, -26, -4);
  ctx.closePath();

  const cowlingGrad = ctx.createLinearGradient(0, -7, 0, 18);
  cowlingGrad.addColorStop(0, lerpColor(sky.wingLight, [255, 255, 255], 0.08));
  cowlingGrad.addColorStop(0.5, lerpColor(sky.wingMid, sky.wingDark, 0.2));
  cowlingGrad.addColorStop(1, lerpColor(sky.wingDark, [8, 10, 14], 0.45));
  ctx.fillStyle = cowlingGrad;
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.3);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Exhaust cone
  ctx.beginPath();
  ctx.moveTo(26, -1);
  ctx.lineTo(39, 3);
  ctx.lineTo(36, 12);
  ctx.lineTo(25, 13);
  ctx.closePath();
  ctx.fillStyle = lerpColor(sky.wingDark, [28, 30, 36], 0.5);
  ctx.fill();

  // Front intake metallic lip
  ctx.beginPath();
  ctx.ellipse(-25, 5.5, 4.2, 9.6, 0, 0, Math.PI * 2);
  ctx.fillStyle = lerpColor([16, 18, 24], sky.wingDark, 0.25);
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.4);
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.restore();
}

function drawTurbopropBody(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette,
  isDash8: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  const aftLen = isDash8 ? 46 : 42;
  ctx.beginPath();
  ctx.moveTo(-26, -6);
  ctx.quadraticCurveTo(0, -10, 26, -4);
  ctx.lineTo(aftLen, 3);
  ctx.lineTo(aftLen - 4, 10);
  ctx.quadraticCurveTo(8, 13, -24, 10);
  ctx.quadraticCurveTo(-30, 4, -26, -6);
  ctx.closePath();

  const bodyGrad = ctx.createLinearGradient(0, -9, 0, 12);
  bodyGrad.addColorStop(0, lerpColor(sky.wingLight, [255, 255, 255], 0.1));
  bodyGrad.addColorStop(0.55, lerpColor(sky.wingMid, sky.wingDark, 0.25));
  bodyGrad.addColorStop(1, lerpColor(sky.wingDark, [10, 12, 16], 0.45));
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.35);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Intake scoop below spinner
  ctx.beginPath();
  ctx.ellipse(-25, 6.5, 4.5, 3.2, 0.1, 0, Math.PI * 2);
  ctx.fillStyle = lerpColor([14, 16, 22], sky.wingDark, 0.25);
  ctx.fill();

  // Exhaust stub aft-side
  ctx.beginPath();
  ctx.moveTo(22, 4);
  ctx.lineTo(32, 6);
  ctx.lineTo(30, 11);
  ctx.lineTo(20, 9);
  ctx.closePath();
  ctx.fillStyle = lerpColor(sky.wingDark, [18, 20, 24], 0.55);
  ctx.fill();

  ctx.restore();
}

function drawTurbopropPropeller(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette,
  timeSec: number,
  rpmFrac: number,
  isDash8: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Spinning 6-blade propeller blur disc (stops cleanly when paused or parked!)
  const discX = -32;
  const discY = 2;
  const discRx = 7.5;
  const discRy = isDash8 ? 46 : 44;

  ctx.beginPath();
  ctx.ellipse(discX, discY, discRx, discRy, -0.06, 0, Math.PI * 2);
  ctx.fillStyle = rgbStr(sky.edgeTint, 0.08 + rpmFrac * 0.09);
  ctx.fill();
  ctx.strokeStyle = rgbStr(sky.edgeTint, 0.16 + rpmFrac * 0.11);
  ctx.lineWidth = 0.7;
  ctx.stroke();

  const spinAngle = rpmFrac > 0.02 ? timeSec * (14 + rpmFrac * 18) : 0.42;
  ctx.save();
  ctx.translate(discX, discY);
  ctx.rotate(-0.06);
  ctx.scale(discRx / discRy, 1);
  const bladeCount = 6;
  const bladeAlpha = rpmFrac > 0.1 ? 0.22 : 0.58;
  for (let i = 0; i < bladeCount; i++) {
    const a = spinAngle + (i / bladeCount) * Math.PI * 2;
    const bx = Math.cos(a) * discRy;
    const by = Math.sin(a) * discRy;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(bx, by);
    ctx.strokeStyle =
      rpmFrac > 0.1 ? rgbStr(sky.wingLight, bladeAlpha) : `rgba(24,28,34,${bladeAlpha.toFixed(2)})`;
    ctx.lineWidth = rpmFrac > 0.1 ? 6 : 4;
    ctx.stroke();
  }
  ctx.restore();

  // Dark conical propeller spinner
  ctx.beginPath();
  ctx.moveTo(-26, -4.5);
  ctx.quadraticCurveTo(-36, 0, -40, 2);
  ctx.quadraticCurveTo(-36, 4.5, -26, 8);
  ctx.closePath();
  ctx.fillStyle = lerpColor([28, 32, 40], sky.wingDark, 0.3);
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.5);
  ctx.lineWidth = 0.7;
  ctx.stroke();

  ctx.restore();
}

function getWingNavPoint(
  w: number,
  h: number,
  spec: WingSpec,
  flexNorm: number
): { navX: number; navY: number; flexLiftPx: number } {
  const flexLiftPx = -flexNorm * spec.flexFactor * h * 0.032;
  const tipX = w * spec.tipXFrac;
  const tipY = h * spec.tipYFrac + flexLiftPx;

  let navX = tipX + w * 0.01;
  let navY = tipY + h * 0.008;

  if (spec.winglet === 'sharklet') {
    navX = tipX + w * 0.024;
    navY = tipY + h * 0.004;
  } else if (spec.winglet === 'split-scimitar') {
    navX = tipX + w * 0.02;
    navY = tipY + h * 0.008;
  } else if (spec.winglet === 'fence') {
    navX = tipX + w * 0.026;
    navY = tipY + h * 0.012;
  } else if (spec.winglet === 'blended') {
    navX = tipX + w * 0.02;
    navY = tipY + h * 0.005;
  } else if (spec.winglet === 'straight') {
    navX = tipX + w * 0.016;
    navY = tipY + h * 0.018;
  } else if (spec.winglet === 'raked') {
    navX = tipX + w * 0.018;
    navY = tipY - h * 0.004;
  } else if (spec.winglet === 'delta') {
    navX = tipX + w * 0.008;
    navY = tipY + h * 0.006;
  }

  return { navX, navY, flexLiftPx };
}

function drawWingStatic(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  aircraft: Aircraft,
  sky: SkyPalette,
  flexNorm: number // 0 on ground -> 1 climb/cruise lift flex
): void {
  const spec = getWingSpec(aircraft);
  const flexLiftPx = -flexNorm * spec.flexFactor * h * 0.032;

  ctx.save();

  const tipX = w * spec.tipXFrac;
  const tipY = h * spec.tipYFrac + flexLiftPx;

  const wingGrad = ctx.createLinearGradient(
    0,
    spec.isHighStraight ? h * 0.34 : h * 0.48,
    w * 0.78,
    h * 0.92
  );
  wingGrad.addColorStop(0, lerpColor(sky.wingLight, sky.edgeTint, 0.28));
  wingGrad.addColorStop(0.55, lerpColor(sky.wingMid, sky.wingLight, 0.22));
  wingGrad.addColorStop(1, lerpColor(sky.wingDark, sky.wingMid, 0.32));

  // Under-wing engine nacelle(s) behind wing edge
  const minDim = Math.min(w, h);
  if (spec.engineMode === 'dual') {
    const inbY = h * 0.745 + flexLiftPx * 0.2;
    const outY = h * 0.65 + flexLiftPx * 0.58;
    drawEngineNacelle(ctx, w * 0.285, inbY, minDim / spec.nacelleScaleDiv, sky, spec.chevronNacelle);
    drawEngineNacelle(ctx, w * 0.535, outY, minDim / (spec.nacelleScaleDiv * 1.38), sky, spec.chevronNacelle);
  } else if (spec.engineMode === 'single') {
    drawEngineNacelle(
      ctx,
      w * 0.34,
      h * 0.728 + flexLiftPx * 0.25,
      minDim / spec.nacelleScaleDiv,
      sky,
      spec.chevronNacelle
    );
  }

  // Main wing polygon
  const rootTrailY = h * (1.04 + (spec.chordBoost - 1) * 0.06);
  const rootLeadY = h * (0.635 - (spec.chordBoost - 1) * 0.03);

  ctx.beginPath();
  if (spec.isDelta) {
    // Concorde sweeping ogival delta wing
    ctx.moveTo(-w * 0.05, h * 1.06);
    ctx.lineTo(-w * 0.05, h * 0.69);
    ctx.bezierCurveTo(w * 0.24, h * 0.64, w * 0.54, h * 0.585, tipX, tipY);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.036);
    ctx.quadraticCurveTo(w * 0.56, h * 0.82, w * 0.2, h * 1.08);
    ctx.closePath();
  } else if (spec.isHighStraight) {
    // ATR 72-600 / Dash 8-400 high-wing straight turboprop
    const rootTop = h * 0.34;
    const rootBot = h * (0.54 + (spec.chordBoost - 1) * 0.05);
    ctx.moveTo(-w * 0.05, rootBot);
    ctx.lineTo(-w * 0.05, rootTop);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX + w * 0.015, tipY + h * 0.04);
    ctx.lineTo(w * 0.16, rootBot + h * 0.02);
    ctx.closePath();
  } else if (spec.winglet === 'raked') {
    // Flexed swept wing with dramatic raked wingtip (B787-9 / B777-300ER / B747-8 / E195-E2)
    ctx.moveTo(-w * 0.05, rootTrailY);
    ctx.lineTo(-w * 0.05, rootLeadY);
    ctx.quadraticCurveTo(w * 0.36, h * 0.61 + flexLiftPx * 0.28, w * 0.69, h * 0.568 + flexLiftPx * 0.72);
    ctx.lineTo(tipX, tipY - h * 0.02);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.004);
    ctx.lineTo(w * 0.72, h * 0.618 + flexLiftPx * 0.72);
    ctx.quadraticCurveTo(w * 0.44, h * 0.78 + flexLiftPx * 0.25, w * 0.19, rootTrailY + h * 0.02);
    ctx.closePath();
  } else if (spec.winglet === 'blended' || spec.winglet === 'fence') {
    // A350-900 / A380-800 / G650ER / Citation Longitude gracefully swept wing
    ctx.moveTo(-w * 0.05, rootTrailY);
    ctx.lineTo(-w * 0.05, rootLeadY);
    ctx.quadraticCurveTo(w * 0.42, h * 0.6 + flexLiftPx * 0.35, tipX, tipY);
    ctx.lineTo(tipX + w * 0.018, tipY + h * (spec.winglet === 'fence' ? 0.032 : 0.026));
    ctx.quadraticCurveTo(w * 0.48, h * (0.79 + (spec.chordBoost - 1) * 0.08) + flexLiftPx * 0.25, w * 0.21, rootTrailY + h * 0.02);
    ctx.closePath();
  } else {
    // A320neo / A321XLR / B737 MAX 8 crisp swept narrowbody wing
    ctx.moveTo(-w * 0.05, rootTrailY);
    ctx.lineTo(-w * 0.05, rootLeadY);
    ctx.quadraticCurveTo(w * 0.38, lerp(rootLeadY, tipY, 0.52) + flexLiftPx * 0.15, tipX, tipY);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.028);
    ctx.lineTo(w * 0.22, rootTrailY + h * 0.02);
    ctx.closePath();
  }

  ctx.fillStyle = wingGrad;
  ctx.fill();

  // Leading-edge specular highlight strip
  ctx.beginPath();
  if (spec.isDelta) {
    ctx.moveTo(-w * 0.04, h * 0.69);
    ctx.bezierCurveTo(w * 0.24, h * 0.64, w * 0.54, h * 0.585, tipX, tipY);
  } else if (spec.isHighStraight) {
    ctx.moveTo(-w * 0.04, h * 0.34);
    ctx.lineTo(tipX, tipY);
  } else if (spec.winglet === 'raked') {
    ctx.moveTo(-w * 0.04, rootLeadY);
    ctx.quadraticCurveTo(w * 0.36, h * 0.61 + flexLiftPx * 0.28, w * 0.69, h * 0.568 + flexLiftPx * 0.72);
    ctx.lineTo(tipX, tipY - h * 0.02);
  } else if (spec.winglet === 'blended' || spec.winglet === 'fence') {
    ctx.moveTo(-w * 0.04, rootLeadY);
    ctx.quadraticCurveTo(w * 0.42, h * 0.6 + flexLiftPx * 0.35, tipX, tipY);
  } else {
    ctx.moveTo(-w * 0.04, rootLeadY);
    ctx.quadraticCurveTo(w * 0.38, lerp(rootLeadY, tipY, 0.52) + flexLiftPx * 0.15, tipX, tipY);
  }
  ctx.strokeStyle = lerpColor(sky.edgeTint, [255, 255, 255], 0.18);
  ctx.lineWidth = Math.max(1.2, h * 0.0045);
  ctx.stroke();

  // Panel seams, slat seams, elevons & flap track fairings
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.25);
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = 0.48;
  if (spec.isDelta) {
    for (const frac of [0.22, 0.42, 0.62]) {
      ctx.beginPath();
      ctx.moveTo(w * frac, h * lerp(0.65, 0.6, frac));
      ctx.lineTo(w * (frac + 0.08), h * lerp(0.96, 0.71, frac));
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(w * 0.17, h * 0.96);
    ctx.quadraticCurveTo(w * 0.54, h * 0.76, tipX + w * 0.01, tipY + h * 0.025);
    ctx.stroke();
  } else if (spec.isHighStraight) {
    ctx.beginPath();
    ctx.moveTo(-w * 0.02, h * 0.47);
    ctx.lineTo(tipX + w * 0.005, tipY + h * 0.032);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(-w * 0.02, h * 0.74);
    ctx.lineTo(tipX - w * 0.01, tipY + h * 0.016);
    ctx.stroke();

    if (!spec.isBizjet) {
      ctx.beginPath();
      ctx.moveTo(w * 0.04, h * 0.66);
      ctx.lineTo(tipX * 0.82, tipY + h * 0.028);
      ctx.stroke();
      for (const s of [0.16, 0.34, 0.52, 0.68]) {
        const sx = lerp(0, tipX, s);
        const sy = lerp(rootLeadY, tipY, s);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + w * 0.012, sy + h * 0.034);
        ctx.stroke();
      }
    }

    // Flap track fairings along trailing edge
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.3);
    for (const t of [0.22, 0.4, 0.58, 0.74]) {
      const fx = lerp(w * 0.2, tipX, t);
      const fy = lerp(h * 1.0, tipY + h * 0.032, t);
      const flen = lerp(w * 0.045, w * 0.018, t);
      ctx.beginPath();
      ctx.moveTo(fx, fy - h * 0.012);
      ctx.lineTo(fx + flen, fy + h * 0.018);
      ctx.lineTo(fx + flen * 0.7, fy + h * 0.024);
      ctx.lineTo(fx - flen * 0.15, fy - h * 0.004);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // High-wing turboprop static nacelle body drawn in front of wing edge
  // (spinning propeller disc & spinner are composited dynamically per frame)
  if (spec.engineMode === 'turboprop') {
    drawTurbopropBody(
      ctx,
      w * 0.38,
      h * 0.505 + flexLiftPx * 0.3,
      minDim / spec.nacelleScaleDiv,
      sky,
      spec.turbopropStyle === 'dash8'
    );
  }

  // Distinct wingtip / winglet silhouettes across all 14 aircraft
  if (spec.winglet === 'sharklet') {
    // Tall swept A320neo / A321XLR sharklet
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.028, tipY + h * 0.006);
    ctx.quadraticCurveTo(tipX + w * 0.008, tipY - h * 0.022, tipX + w * 0.036, tipY - h * 0.145);
    ctx.lineTo(tipX + w * 0.046, tipY - h * 0.136);
    ctx.quadraticCurveTo(tipX + w * 0.032, tipY - h * 0.01, tipX + w * 0.018, tipY + h * 0.028);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, [245, 197, 66], 0.05);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.5);
    ctx.lineWidth = 0.95;
    ctx.stroke();
  } else if (spec.winglet === 'split-scimitar') {
    // Boeing 737 MAX 8 unmistakable dual-blade split-scimitar (upward + downward strakes!)
    // Upper swept scimitar blade
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.03, tipY + h * 0.006);
    ctx.bezierCurveTo(
      tipX + w * 0.006,
      tipY - h * 0.014,
      tipX + w * 0.02,
      tipY - h * 0.068,
      tipX + w * 0.034,
      tipY - h * 0.132
    );
    ctx.lineTo(tipX + w * 0.044, tipY - h * 0.124);
    ctx.bezierCurveTo(
      tipX + w * 0.034,
      tipY - h * 0.048,
      tipX + w * 0.024,
      tipY + h * 0.004,
      tipX + w * 0.016,
      tipY + h * 0.024
    );
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingMid, sky.wingDark, 0.35);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.5);
    ctx.lineWidth = 0.95;
    ctx.stroke();

    // Lower downward ventral scimitar blade
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.008, tipY + h * 0.018);
    ctx.quadraticCurveTo(tipX + w * 0.014, tipY + h * 0.045, tipX + w * 0.03, tipY + h * 0.095);
    ctx.lineTo(tipX + w * 0.02, tipY + h * 0.098);
    ctx.quadraticCurveTo(tipX + w * 0.002, tipY + h * 0.056, tipX - w * 0.022, tipY + h * 0.022);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, [14, 16, 22], 0.32);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.45);
    ctx.lineWidth = 0.9;
    ctx.stroke();
  } else if (spec.winglet === 'fence') {
    // Airbus A380-800 iconic upper + lower triangular wingtip fence arrow
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.018, tipY + h * 0.006);
    ctx.lineTo(tipX + w * 0.014, tipY - h * 0.072); // tall upper peak
    ctx.lineTo(tipX + w * 0.028, tipY + h * 0.016); // aft spine
    ctx.lineTo(tipX + w * 0.012, tipY + h * 0.078); // lower ventral peak
    ctx.lineTo(tipX - w * 0.014, tipY + h * 0.028);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.2);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.52);
    ctx.lineWidth = 1.0;
    ctx.stroke();
  } else if (spec.winglet === 'blended') {
    // Graceful curved blended scimitar winglet (A350-900 / G650ER / Citation Longitude)
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.038, tipY + h * 0.01);
    ctx.bezierCurveTo(
      tipX + w * 0.01,
      tipY - h * 0.008,
      tipX + w * 0.028,
      tipY - h * 0.068,
      tipX + w * 0.038,
      tipY - h * 0.135
    );
    ctx.lineTo(tipX + w * 0.048, tipY - h * 0.125);
    ctx.bezierCurveTo(
      tipX + w * 0.04,
      tipY - h * 0.045,
      tipX + w * 0.028,
      tipY + h * 0.006,
      tipX + w * 0.018,
      tipY + h * 0.028
    );
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingMid, sky.wingDark, 0.42);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.55);
    ctx.lineWidth = 0.95;
    ctx.stroke();
  } else if (spec.winglet === 'straight') {
    // Classic clean rounded wingtip fairing (ATR 72-600 / Dash 8-400)
    ctx.beginPath();
    ctx.ellipse(tipX + w * 0.01, tipY + h * 0.02, w * 0.011, h * 0.022, -0.25, 0, Math.PI * 2);
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.4);
    ctx.fill();
  } else if (spec.winglet === 'raked') {
    // Sharp swept raked tip accent strip
    ctx.beginPath();
    ctx.moveTo(w * 0.69, h * 0.568 + flexLiftPx * 0.72);
    ctx.lineTo(tipX, tipY - h * 0.02);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.002);
    ctx.strokeStyle = lerpColor(sky.edgeTint, [255, 255, 255], 0.25);
    ctx.lineWidth = 1.1;
    ctx.stroke();
  } else if (spec.winglet === 'delta') {
    // Concorde slim wingtip pod
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.004, tipY);
    ctx.lineTo(tipX + w * 0.024, tipY + h * 0.032);
    ctx.lineTo(tipX + w * 0.016, tipY + h * 0.04);
    ctx.closePath();
    ctx.fillStyle = rgbStr(sky.wingDark);
    ctx.fill();
  }

  ctx.restore();
}

function drawWingDynamicOverlays(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  aircraft: Aircraft,
  sky: SkyPalette,
  vibOffsetY: number,
  flexNorm: number,
  timeSec: number,
  rpmFrac: number
): void {
  const spec = getWingSpec(aircraft);
  const { navX, navY, flexLiftPx } = getWingNavPoint(w, h, spec, flexNorm);

  if (spec.engineMode === 'turboprop') {
    const minDim = Math.min(w, h);
    drawTurbopropPropeller(
      ctx,
      w * 0.38,
      h * 0.505 + flexLiftPx * 0.3 + vibOffsetY,
      minDim / spec.nacelleScaleDiv,
      sky,
      timeSec,
      rpmFrac,
      spec.turbopropStyle === 'dash8'
    );
  }

  // Starboard (right wing) navigation light (aviation emerald #3DA66B) with soft radial halo (zero shadowBlur)
  const nightBoost = clamp(sky.starAlpha * 0.75 + 0.25, 0.25, 1);
  const starboardGreen: [number, number, number] = [61, 166, 107];
  const beaconRed: [number, number, number] = [217, 72, 72];
  drawSoftHaloLight(ctx, navX, navY + vibOffsetY, 1.65, 8.5, starboardGreen, 0.88 * nightBoost);

  // Faint red fuselage belly anti-collision beacon wash under wing root on dark nights
  if (sky.lightBoost > 0.62) {
    const beaconCycle = timeSec % 1.65;
    if (beaconCycle < 0.12) {
      const beaconFade = Math.sin((beaconCycle / 0.12) * Math.PI);
      const beaconNightAmt = clamp((sky.lightBoost - 0.62) / 0.38, 0, 1);
      drawSoftHaloLight(
        ctx,
        w * 0.08,
        h * 0.96 + vibOffsetY,
        0,
        Math.min(w, h) * 0.16,
        beaconRed,
        0.22 * beaconFade * beaconNightAmt
      );
    }
  }

  // Faint periodic double-blink white wingtip strobe (zero shadowBlur)
  const strobeCycle = timeSec % 2.15;
  const strobeOn =
    strobeCycle < 0.07 || (strobeCycle > 0.15 && strobeCycle < 0.21);
  if (strobeOn) {
    drawSoftHaloLight(
      ctx,
      navX + 1.4,
      navY + vibOffsetY,
      2.0,
      14.5,
      [236, 239, 244],
      0.78 * clamp(nightBoost + 0.12, 0.35, 1)
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Main CabinWindow component                                                 */
/* -------------------------------------------------------------------------- */

export function CabinWindow({
  aircraft,
  origin,
  destination,
  telemetry,
  registration,
  viewMode,
  timeOfDay,
  shadeLevel,
  onShadeChange,
  paused = false,
  compact = false,
  ecoMode = true,
  showTraffic = true,
  weatherCloudDensity = 0.45,
  weatherHazeDensity = 0.2,
  className = '',
}: CabinWindowProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const skyCacheRef = useRef<OffscreenCache | null>(null);
  const wingCacheRef = useRef<OffscreenCache | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDrawRef = useRef<number>(0);
  const animTimeRef = useRef<number>(0);
  const scrollDistRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const dragShadeRef = useRef<{ active: boolean; pointerId: number }>({
    active: false,
    pointerId: -1,
  });

  const [draggingShade, setDraggingShade] = useState(false);

  const clampedShade = clamp(shadeLevel, 0, 1);
  const clampedCloudDensity = clamp(weatherCloudDensity, 0, 1);
  const clampedHazeDensity = clamp(weatherHazeDensity, 0, 1);
  const isFullyShaded = clampedShade >= 0.995;
  const propsRef = useRef({
    aircraft,
    origin,
    destination,
    telemetry,
    viewMode,
    timeOfDay,
    shade: clampedShade,
    paused,
    compact,
    ecoMode,
    showTraffic,
    weatherCloudDensity: clampedCloudDensity,
    weatherHazeDensity: clampedHazeDensity,
  });
  propsRef.current = {
    aircraft,
    origin,
    destination,
    telemetry,
    viewMode,
    timeOfDay,
    shade: clampedShade,
    paused,
    compact,
    ecoMode,
    showTraffic,
    weatherCloudDensity: clampedCloudDensity,
    weatherHazeDensity: clampedHazeDensity,
  };

  function computeScrollSpeed(tel: FlightTelemetry, isPaused: boolean): number {
    if (isPaused || tel.phase === 'BOARDING' || tel.phase === 'ARRIVED') return 0;
    if (tel.phase === 'TAXI') {
      const spdFactor = clamp(tel.groundSpeedKts / 18, 0.35, 1.2);
      return 0.048 * spdFactor;
    }
    if (tel.phase === 'TAKEOFF_CLIMB') {
      // Smoothly accelerating takeoff roll then gentler horizontal ground parallax
      if (tel.phaseProgress < 0.38) {
        const accel = smoothstep(0, 0.32, tel.phaseProgress);
        return lerp(0.03, 0.42, accel * accel);
      }
      return lerp(0.28, 0.06, smoothstep(0.38, 0.9, tel.phaseProgress));
    }
    if (tel.phase === 'LANDING') {
      if (tel.phaseProgress < 0.72) {
        return 0.09;
      }
      // Smooth rollout deceleration
      const decel = smoothstep(0.72, 1.0, tel.phaseProgress);
      return lerp(0.34, 0.02, decel);
    }
    if (tel.phase === 'DESCENT') {
      return 0.05;
    }
    return 0.015;
  }

  function drawScene(simTimeSec: number): void {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const p = propsRef.current;
    const tel: FlightTelemetry = p.telemetry;
    const localHour = p.timeOfDay === 'auto' ? getLocalSolarHour(tel.position.lon) : 0;
    const solarBucket = p.timeOfDay === 'auto' ? Math.round(localHour / 0.05) : 0;
    const altBucket = Math.round(tel.altitudeFt / 500);
    const sky = resolveSkyPalette(
      p.timeOfDay,
      localHour,
      tel.altitudeFt,
      p.aircraft.isSupersonic
    );
    const cloudDensity = p.weatherCloudDensity;
    const hazeDensity = p.weatherHazeDensity;
    const cloudQ = Math.round(cloudDensity * 10);
    const hazeQ = Math.round(hazeDensity * 10);

    const cruiseAlt = Math.max(10000, p.aircraft.cruiseAltitudeFt);
    const altFrac = clamp(tel.altitudeFt / cruiseAlt, 0, 1);

    // Phase-accurate horizon & pitch behavior
    let horizonFrac = 0.56;
    let pitchTiltRad = 0;
    if (tel.phase === 'BOARDING' || tel.phase === 'TAXI' || tel.phase === 'ARRIVED') {
      horizonFrac = 0.58;
    } else if (tel.phase === 'TAKEOFF_CLIMB') {
      if (tel.phaseProgress < 0.28) {
        horizonFrac = 0.6;
      } else if (tel.phaseProgress < 0.42) {
        // Smooth rotation: pitch nose-left upward (counter-clockwise horizon tilt) as aircraft lifts off
        const rot = smoothstep(0.28, 0.42, tel.phaseProgress);
        horizonFrac = lerp(0.6, 0.49, rot);
        pitchTiltRad = lerp(0, -0.048, rot);
      } else {
        const climbSettle = smoothstep(0.42, 0.88, tel.phaseProgress);
        horizonFrac = lerp(0.49, 0.53, climbSettle);
        pitchTiltRad = lerp(-0.048, 0, climbSettle);
      }
    } else if (tel.phase === 'CRUISE') {
      horizonFrac = 0.53;
    } else if (tel.phase === 'DESCENT') {
      horizonFrac = lerp(0.53, 0.585, tel.phaseProgress);
    } else if (tel.phase === 'LANDING') {
      if (tel.phaseProgress < 0.64) {
        horizonFrac = 0.585;
      } else if (tel.phaseProgress < 0.74) {
        // Gentle flare cushion right before touchdown at 0.72
        const flare = smoothstep(0.64, 0.72, tel.phaseProgress);
        horizonFrac = lerp(0.585, 0.555, flare);
        pitchTiltRad = lerp(0, -0.022, flare);
      } else {
        const settle = smoothstep(0.74, 0.86, tel.phaseProgress);
        horizonFrac = lerp(0.555, 0.59, settle);
        pitchTiltRad = lerp(-0.022, 0, settle);
      }
    }
    const horizonY = Math.round(h * horizonFrac);

    // 1. Cached static sky gradient + sun/moon + stratosphere + METAR haze band
    const skyCacheKey = `${tw}x${th}|h${horizonY}|${p.timeOfDay}|s${solarBucket}|a${altBucket}|c${cloudQ}|z${hazeQ}|${p.aircraft.isSupersonic ? 1 : 0}`;
    let skyCache = skyCacheRef.current;
    if (!skyCache || skyCache.key !== skyCacheKey) {
      const off = skyCache?.canvas ?? document.createElement('canvas');
      if (off.width !== tw || off.height !== th) {
        off.width = tw;
        off.height = th;
      }
      const sctx = off.getContext('2d');
      if (sctx) {
        sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sctx.clearRect(0, 0, w, h);

        // Atmospheric sky gradient (subtly muted under heavy overcast)
        const overcastMute = cloudDensity * 0.22;
        const skyGrad = sctx.createLinearGradient(0, 0, 0, horizonY + h * 0.05);
        skyGrad.addColorStop(0, lerpColor(sky.zenith, sky.cloudBase, overcastMute * 0.7));
        skyGrad.addColorStop(0.58, lerpColor(sky.mid, sky.cloudBase, overcastMute));
        skyGrad.addColorStop(1, lerpColor(sky.horizon, sky.cloudBase, overcastMute * 0.35));
        sctx.fillStyle = skyGrad;
        sctx.fillRect(0, 0, w, h);

        // Subtle realistic sun or crescent moon disk
        if (sky.sunAlpha > 0.04) {
          const sunX = w * 0.62;
          const sunY = horizonY + h * sky.sunY;
          const haloR = Math.min(w, h) * 0.34;
          const sunAtten = 1 - cloudDensity * 0.35;
          const halo = sctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, haloR);
          halo.addColorStop(0, rgbStr(sky.sunColor, sky.sunAlpha * 0.62 * sunAtten));
          halo.addColorStop(0.22, rgbStr(sky.sunColor, sky.sunAlpha * 0.2 * sunAtten));
          halo.addColorStop(1, 'rgba(245,197,66,0)');
          sctx.fillStyle = halo;
          sctx.beginPath();
          sctx.arc(sunX, sunY, haloR, 0, Math.PI * 2);
          sctx.fill();

          sctx.beginPath();
          sctx.arc(sunX, sunY, Math.max(6, Math.min(w, h) * 0.028), 0, Math.PI * 2);
          sctx.fillStyle = rgbStr(sky.sunColor, sky.sunAlpha * sunAtten);
          sctx.fill();
        }

        if (sky.moonAlpha > 0.04) {
          const moonX = w * 0.72;
          const moonY = h * 0.21;
          const mr = Math.max(6, Math.min(w, h) * 0.026);
          sctx.beginPath();
          sctx.arc(moonX, moonY, mr, 0, Math.PI * 2);
          sctx.fillStyle = rgbStr([216, 222, 232], sky.moonAlpha * (1 - cloudDensity * 0.28));
          sctx.fill();
          sctx.beginPath();
          sctx.arc(moonX - mr * 0.36, moonY - mr * 0.14, mr * 0.88, 0, Math.PI * 2);
          sctx.fillStyle = lerpColor(sky.zenith, sky.mid, 0.25);
          sctx.fill();
        }

        // Lower earth / horizon wash (matte aviation tone, NO city-light grids!)
        const curvatureDrop = altFrac * h * 0.026;
        const groundGrad = sctx.createLinearGradient(0, horizonY - curvatureDrop, 0, h);
        groundGrad.addColorStop(0, lerpColor(sky.horizon, sky.ground, 0.56));
        groundGrad.addColorStop(0.28, lerpColor(sky.ground, sky.cloudBase, 0.18));
        groundGrad.addColorStop(1, lerpColor(sky.ground, [8, 10, 14], 0.38));

        sctx.beginPath();
        sctx.moveTo(0, h);
        sctx.lineTo(0, horizonY + curvatureDrop);
        sctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
        sctx.lineTo(w, h);
        sctx.closePath();
        sctx.fillStyle = groundGrad;
        sctx.fill();

        // METAR-driven matte atmospheric haze band straddling the horizon
        const hazeAlpha = 0.08 + hazeDensity * 0.34;
        const hazeUp = h * (0.04 + hazeDensity * 0.11);
        const hazeDown = h * (0.03 + hazeDensity * 0.08);
        const hazeBand = sctx.createLinearGradient(0, horizonY - hazeUp, 0, horizonY + hazeDown);
        const hazeColor = lerpRgb(sky.horizon, sky.cloudTop, 0.35);
        hazeBand.addColorStop(0, rgbStr(hazeColor, 0));
        hazeBand.addColorStop(0.55, rgbStr(hazeColor, hazeAlpha));
        hazeBand.addColorStop(1, rgbStr(hazeColor, 0));
        sctx.fillStyle = hazeBand;
        sctx.fillRect(0, horizonY - hazeUp, w, hazeUp + hazeDown);

        // Crisp horizon atmospheric haze limb
        sctx.beginPath();
        sctx.moveTo(0, horizonY + curvatureDrop);
        sctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
        sctx.strokeStyle = lerpColor(sky.horizon, sky.edgeTint, 0.35);
        sctx.globalAlpha = clamp(0.28 + hazeDensity * 0.22, 0.2, 0.52);
        sctx.lineWidth = 1.5;
        sctx.stroke();
        sctx.globalAlpha = 1;
      }
      skyCache = { canvas: off, key: skyCacheKey };
      skyCacheRef.current = skyCache;
    }

    ctx.drawImage(skyCache.canvas, 0, 0, w, h);

    // 2. Twinkling stars (night / twilight / high altitude)
    if (sky.starAlpha > 0.02) {
      const starWeatherFade = 1 - cloudDensity * 0.45;
      for (let i = 0; i < STARS.length; i++) {
        const s = STARS[i];
        const sx = s.x * w;
        const sy = s.y * horizonY * 1.12;
        const twinkle = 0.72 + 0.28 * Math.sin(simTimeSec * s.speed + s.phase);
        const alpha =
          s.baseAlpha *
          sky.starAlpha *
          starWeatherFade *
          twinkle *
          (1 - clamp((sy / horizonY) * 0.65, 0, 0.85));
        if (alpha < 0.03) continue;
        ctx.fillStyle = `rgba(234,236,239,${alpha.toFixed(2)})`;
        ctx.fillRect(sx, sy, s.r, s.r);
      }
    }

    // 3. Occasional distant high-altitude crossing contrail / strobe on cruise horizon
    if (
      p.showTraffic &&
      tel.phase === 'CRUISE' &&
      (p.viewMode === 'wing' || p.viewMode === 'horizon' || p.viewMode === 'split')
    ) {
      const routeSeed =
        p.origin.iata.charCodeAt(0) +
        p.destination.iata.charCodeAt(Math.min(1, p.destination.iata.length - 1));
      const trafficClockSec = p.ecoMode
        ? Math.floor(Date.now() / ECO_STATIC_INTERVAL_MS) * (ECO_STATIC_INTERVAL_MS / 1000)
        : simTimeSec;
      drawDistantCruiseTraffic(
        ctx,
        w,
        h,
        horizonY,
        sky,
        trafficClockSec,
        cloudDensity,
        routeSeed
      );
    }

    // 5. Phase-accurate layered parallax clouds behind airport during ground / above below during cruise
    const isGroundAirportVisible =
      tel.phase === 'BOARDING' ||
      tel.phase === 'TAXI' ||
      tel.phase === 'ARRIVED' ||
      (tel.phase === 'TAKEOFF_CLIMB' && tel.phaseProgress < 0.52) ||
      (tel.phase === 'LANDING' && tel.phaseProgress >= 0.0);

    const cloudSpeedBase =
      tel.phase === 'CRUISE'
        ? 0.032
        : tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'DESCENT'
          ? 0.056
          : 0.008;

    const cloudBandTop = isGroundAirportVisible
      ? lerp(h * 0.1, h * 0.24, altFrac)
      : lerp(horizonY - h * 0.18, horizonY + h * 0.02, clamp(altFrac * 1.15, 0, 1));
    const cloudBandHeight = isGroundAirportVisible ? h * 0.26 : lerp(h * 0.18, h * 0.44, altFrac);

    const cloudDensityOpacity = lerp(0.42, 1.38, cloudDensity);
    const cloudThicknessMul = lerp(0.74, 1.34, cloudDensity);
    const cloudWidthMul = lerp(0.86, 1.22, cloudDensity);

    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i];
      if (isGroundAirportVisible && c.layer === 2 && tel.phase !== 'TAKEOFF_CLIMB') continue;
      if (cloudDensity < 0.18 && c.layer === 1 && i % 2 === 1) continue;
      const layerSpeed = cloudSpeedBase * (c.layer === 0 ? 0.45 : c.layer === 1 ? 0.9 : 1.55);
      const wrapW = 1.4;
      const cx = ((((c.x + simTimeSec * layerSpeed) % wrapW) + wrapW) % wrapW - 0.2) * w;
      const cy = cloudBandTop + c.y * cloudBandHeight;
      const rx = c.w * w * 0.5 * cloudWidthMul;
      const ry = c.h * h * 0.5 * cloudThicknessMul;

      const baseLayerAlpha =
        tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0.28
          : c.layer === 0
            ? 0.4
            : c.layer === 1
              ? 0.55
              : 0.72;
      const alphaBase = clamp(baseLayerAlpha * cloudDensityOpacity, 0.12, 0.9);

      const puffGrad = ctx.createLinearGradient(cx, cy - ry, cx, cy + ry);
      puffGrad.addColorStop(
        0,
        `rgba(${Math.round(sky.cloudTop[0] * c.shade)},${Math.round(sky.cloudTop[1] * c.shade)},${Math.round(sky.cloudTop[2] * c.shade)},${alphaBase.toFixed(2)})`
      );
      puffGrad.addColorStop(1, rgbStr(sky.cloudBase, alphaBase * 0.85));

      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = puffGrad;
      ctx.fill();
    }

    // 6. Phase-accurate Airport & Runway Scenery
    const groundH = Math.max(1, h - horizonY);
    const scroll = scrollDistRef.current;

    if (tel.phase === 'BOARDING' || tel.phase === 'ARRIVED') {
      // Stationary gate scene: terminal + jet bridge + rotating ATC beacon + parked GSE + taxiway tarmac
      const gateScroll = tel.phase === 'ARRIVED' ? 0.42 : 0.0;
      const towerX = tel.phase === 'ARRIVED' ? w * 0.76 : w * 0.72;
      drawDistantHangars(ctx, w, horizonY, gateScroll, sky, 1);
      drawControlTower(ctx, towerX, horizonY, clamp(w / 520, 0.72, 1.15), sky, simTimeSec, 1);
      drawTerminalAndJetBridges(ctx, w, horizonY, gateScroll, sky, 1, true);
      drawTarmacAndTaxiway(ctx, w, h, horizonY, gateScroll, simTimeSec, sky, 1, false);
      drawGseVehicles(ctx, w, horizonY, groundH, gateScroll, simTimeSec, false, sky, 1);
    } else if (tel.phase === 'TAXI') {
      // Layered horizontal parallax taxi (left-to-right) past hangars, ATC tower, terminal bays, GSE, lights & wig-wag bars
      const towerX = (wrap01(0.24 + scroll * 0.48) - 0.12) * (w * 1.4);
      drawDistantHangars(ctx, w, horizonY, scroll, sky, 1);
      if (towerX > -60 && towerX < w + 60) {
        drawControlTower(ctx, towerX, horizonY, clamp(w / 520, 0.72, 1.15), sky, simTimeSec, 1);
      }
      drawTerminalAndJetBridges(ctx, w, horizonY, scroll * 0.85, sky, 1, false);
      drawTarmacAndTaxiway(ctx, w, h, horizonY, scroll, simTimeSec, sky, 1, true);
      drawGseVehicles(ctx, w, horizonY, groundH, scroll, simTimeSec, true, sky, 1);
    } else if (tel.phase === 'TAKEOFF_CLIMB') {
      // Active runway roll (0..0.28) -> smooth rotation pitch-up (0.28..0.42) -> climb into clouds (0.42..1.0)
      const rwyFade = 1 - smoothstep(0.32, 0.56, tel.phaseProgress);
      const rollFrac = clamp(tel.phaseProgress / 0.42, 0, 1);

      if (rwyFade > 0.02) {
        const dropOffset = smoothstep(0.28, 0.56, tel.phaseProgress) * groundH * 0.58;
        const rwyHorizon = horizonY + dropOffset;

        // Distant receding terminal & ATC tower silhouette behind the runway (scrolling left-to-right)
        const towerX = (wrap01(0.32 + scroll * 0.35) - 0.1) * (w * 1.35);
        drawDistantHangars(ctx, w, rwyHorizon, scroll * 0.6, sky, rwyFade * 0.75);
        if (towerX > -50 && towerX < w + 50) {
          drawControlTower(ctx, towerX, rwyHorizon, clamp(w / 560, 0.65, 1.05), sky, simTimeSec, rwyFade * 0.85);
        }
        drawTerminalAndJetBridges(ctx, w, rwyHorizon, scroll * 0.55, sky, rwyFade * 0.8, false);
        drawActiveRunway(ctx, w, h, rwyHorizon, scroll, rollFrac, sky, rwyFade, pitchTiltRad);

        // Atmospheric haze veil softening the airport as you climb away
        const hazeAmt = smoothstep(0.28, 0.56, tel.phaseProgress);
        if (hazeAmt > 0.02) {
          ctx.fillStyle = rgbStr(sky.horizon, hazeAmt * 0.55);
          ctx.fillRect(0, horizonY, w, groundH);
        }
      }
    } else if (tel.phase === 'DESCENT') {
      // Reveal distant airport airfield + approach lighting + PAPI below ~7500 ft or late descent
      const altFade = tel.altitudeFt < 7500 ? 1 - clamp(tel.altitudeFt / 7500, 0, 1) : 0;
      const progFade = smoothstep(0.68, 1.0, tel.phaseProgress);
      const reveal = Math.max(altFade * 0.85, progFade * 0.78);
      if (reveal > 0.04) {
        drawApproachAndPapi(ctx, w, h, horizonY, reveal * 0.32, simTimeSec, sky, reveal);
        // Subtle atmospheric haze layer softening distant airfield
        ctx.fillStyle = rgbStr(sky.horizon, (1 - reveal * 0.7) * 0.45);
        ctx.fillRect(0, horizonY, w, groundH * 0.45);
      }
    } else if (tel.phase === 'LANDING') {
      const touchdown = 0.72;
      if (tel.phaseProgress < touchdown) {
        // Final approach with approach lights & 4-light PAPI glideslope indicator
        const appProg = tel.phaseProgress / touchdown;
        const rwyCrossfade = smoothstep(0.78, 1.0, appProg);
        drawApproachAndPapi(ctx, w, h, horizonY, appProg, simTimeSec, sky, 1 - rwyCrossfade * 0.85);
        if (rwyCrossfade > 0.02) {
          const towerX = w * 0.78;
          drawControlTower(ctx, towerX, horizonY, clamp(w / 540, 0.68, 1.08), sky, simTimeSec, rwyCrossfade);
          drawActiveRunway(ctx, w, h, horizonY, scroll, 0.06 + rwyCrossfade * 0.08, sky, rwyCrossfade, pitchTiltRad);
        }
      } else {
        // Rollout on active runway decelerating smoothly past distance signs ('4', '2') left-to-right
        const rollOut = (tel.phaseProgress - touchdown) / (1 - touchdown);
        const towerX = (wrap01(0.22 + scroll * 0.32) - 0.1) * (w * 1.3);
        drawDistantHangars(ctx, w, horizonY, scroll * 0.5, sky, 0.85);
        if (towerX > -50 && towerX < w + 50) {
          drawControlTower(ctx, towerX, horizonY, clamp(w / 520, 0.72, 1.12), sky, simTimeSec, 0.92);
        }
        drawTerminalAndJetBridges(ctx, w, horizonY, scroll * 0.65, sky, 0.88, false);
        drawActiveRunway(ctx, w, h, horizonY, scroll, lerp(0.22, 0.92, rollOut), sky, 1, pitchTiltRad);
      }
    }

    // 7. Soft foreground cloud deck wispy pass during high-altitude cruise / climb / descent
    if (!isGroundAirportVisible || (tel.phase === 'TAKEOFF_CLIMB' && tel.phaseProgress > 0.42)) {
      const baseDeckAlpha =
        tel.phase === 'CRUISE'
          ? 0.24
          : tel.phase === 'TAKEOFF_CLIMB'
            ? smoothstep(0.42, 0.82, tel.phaseProgress) * 0.22
            : 0.14;
      const deckAlpha = clamp(
        baseDeckAlpha * lerp(0.5, 1.45, cloudDensity) + hazeDensity * 0.16,
        0,
        0.58
      );
      if (deckAlpha > 0.02) {
        const hazeGrad = ctx.createLinearGradient(0, horizonY - h * 0.02, 0, horizonY + h * 0.14);
        hazeGrad.addColorStop(0, rgbStr(sky.cloudTop, deckAlpha * 0.6));
        hazeGrad.addColorStop(1, rgbStr(sky.cloudTop, 0));
        ctx.fillStyle = hazeGrad;
        ctx.fillRect(0, horizonY - h * 0.02, w, h * 0.16);
      }
    }

    // 8. Aircraft Wing & Engine Silhouette with realistic wing-flex & vibration
    if (p.viewMode === 'wing' || p.viewMode === 'split') {
      let vibAmp = 0;
      let flexNorm = 0;
      let rpmFrac = 0;

      if (!p.paused && tel.phase !== 'BOARDING' && tel.phase !== 'ARRIVED') {
        if (tel.phase === 'TAXI') {
          vibAmp = 0.68;
          flexNorm = 0.08;
          rpmFrac = 0.36;
        } else if (tel.phase === 'TAKEOFF_CLIMB') {
          const isRoll = tel.phaseProgress < 0.34;
          vibAmp = isRoll ? 1.45 : 0.72;
          flexNorm = smoothstep(0.22, 0.55, tel.phaseProgress);
          rpmFrac = 1.0;
        } else if (tel.phase === 'CRUISE') {
          vibAmp = 0.34;
          flexNorm = 0.86;
          rpmFrac = 0.84;
        } else if (tel.phase === 'DESCENT') {
          vibAmp = 0.42;
          flexNorm = lerp(0.82, 0.45, tel.phaseProgress);
          rpmFrac = 0.68;
        } else if (tel.phase === 'LANDING') {
          const isTouchdownBump = tel.phaseProgress > 0.7 && tel.phaseProgress < 0.77;
          vibAmp = isTouchdownBump ? 2.1 : tel.phaseProgress >= 0.72 ? 1.1 : 0.72;
          flexNorm = tel.phaseProgress < 0.72 ? 0.52 : lerp(0.42, 0.06, (tel.phaseProgress - 0.72) / 0.28);
          rpmFrac = tel.phaseProgress < 0.72 ? 0.58 : 0.32;
        }
      }

      const vibY =
        vibAmp > 0
          ? Math.sin(simTimeSec * 12.5) * vibAmp * 0.42 + Math.sin(simTimeSec * 2.2) * vibAmp * 0.82
          : 0;
      const vibOffsetY = Math.round(vibY);
      const flexQuantized = Math.round(flexNorm * 25) / 25;
      const wingAltBucket = Math.round(tel.altitudeFt / 1000);
      const wingCacheKey = `${tw}x${th}|${p.aircraft.id}|f${flexQuantized}|${p.timeOfDay}|s${solarBucket}|a${wingAltBucket}|${p.aircraft.isSupersonic ? 1 : 0}`;

      let wingCache = wingCacheRef.current;
      if (!wingCache || wingCache.key !== wingCacheKey) {
        const off = wingCache?.canvas ?? document.createElement('canvas');
        if (off.width !== tw || off.height !== th) {
          off.width = tw;
          off.height = th;
        }
        const wctx = off.getContext('2d');
        if (wctx) {
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          wctx.clearRect(0, 0, w, h);
          drawWingStatic(wctx, w, h, p.aircraft, sky, flexQuantized);
        }
        wingCache = { canvas: off, key: wingCacheKey };
        wingCacheRef.current = wingCache;
      }

      ctx.drawImage(wingCache.canvas, 0, vibOffsetY, w, h);
      drawWingDynamicOverlays(
        ctx,
        w,
        h,
        p.aircraft,
        sky,
        vibOffsetY,
        flexQuantized,
        simTimeSec,
        rpmFrac
      );
    }
  }

  function stopLoop(): void {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }

  function shouldAnimate(): boolean {
    const p = propsRef.current;
    if (p.viewMode === 'pure') return false;
    if (p.paused) return false;
    if (p.shade >= 0.995) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    return true;
  }

  function scheduleNextTick(): void {
    if (timerRef.current !== null || rafRef.current !== null) return;
    if (!shouldAnimate()) return;

    const p = propsRef.current;
    const intervalMs = getFrameIntervalMs(p.telemetry.phase, p.ecoMode);
    const elapsed = lastDrawRef.current === 0 ? intervalMs : performance.now() - lastDrawRef.current;
    const delayMs = Math.max(0, Math.round(intervalMs - elapsed));

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!shouldAnimate()) return;

      rafRef.current = requestAnimationFrame((now) => {
        rafRef.current = null;
        if (!shouldAnimate()) return;

        const cur = propsRef.current;
        const dtSec = Math.min(Math.max(0, (now - lastTickRef.current) / 1000), 0.25);
        lastTickRef.current = now;

        // In Eco Mode static phases (CRUISE/BOARDING/ARRIVED), hold clouds/stars still
        // and only refresh the frame every 15s for gentle solar/altitude progression (~0% CPU).
        const ecoStatic = cur.ecoMode && isStaticEcoPhase(cur.telemetry.phase);
        if (!ecoStatic) {
          animTimeRef.current += dtSec;
          scrollDistRef.current += dtSec * computeScrollSpeed(cur.telemetry, cur.paused);
        }

        lastDrawRef.current = now;
        drawScene(animTimeRef.current);
        scheduleNextTick();
      });
    }, delayMs);
  }

  function startLoop(): void {
    if (timerRef.current !== null || rafRef.current !== null) return;
    if (!shouldAnimate()) return;
    lastTickRef.current = performance.now();
    scheduleNextTick();
  }

  // Lifecycle: ResizeObserver, visibilitychange, and zero-busy-loop setTimeout scheduler
  useEffect(() => {
    if (viewMode === 'pure') {
      stopLoop();
      skyCacheRef.current = null;
      wingCacheRef.current = null;
      return;
    }

    const frame = frameRef.current;
    if (!frame) return;

    const updateSize = () => {
      const rect = frame.getBoundingClientRect();
      sizeRef.current = { width: Math.floor(rect.width), height: Math.floor(rect.height) };
      if (!document.hidden && propsRef.current.shade < 0.995) {
        drawScene(animTimeRef.current);
        lastDrawRef.current = performance.now();
      }
    };

    updateSize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(frame);
    } else {
      window.addEventListener('resize', updateSize);
    }

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else if (propsRef.current.shade < 0.995) {
        drawScene(animTimeRef.current);
        lastDrawRef.current = performance.now();
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    startLoop();

    return () => {
      stopLoop();
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', updateSize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [viewMode, paused, isFullyShaded, ecoMode, telemetry.phase]);

  // Release offscreen caches on unmount.
  useEffect(() => {
    return () => {
      skyCacheRef.current = null;
      wingCacheRef.current = null;
    };
  }, []);

  // Immediate crisp redraw on discrete visual prop changes (never every 1s telemetry tick in cruise)
  useEffect(() => {
    if (viewMode === 'pure' || document.hidden || isFullyShaded) return;
    drawScene(animTimeRef.current);
    lastDrawRef.current = performance.now();
  }, [
    aircraft.id,
    telemetry.phase,
    timeOfDay,
    viewMode,
    compact,
    origin.iata,
    destination.iata,
    isFullyShaded,
    ecoMode,
    showTraffic,
    Math.round(clampedCloudDensity * 10),
    Math.round(clampedHazeDensity * 10),
  ]);

  // Interactive shade calculation from vertical pointer position inside frame
  const applyShadeFromClientY = (clientY: number) => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = clamp((clientY - rect.top) / rect.height, 0, 1);
    onShadeChange(Math.round(ratio * 100) / 100);
  };

  const handleFramePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    dragShadeRef.current = { active: true, pointerId: e.pointerId };
    setDraggingShade(true);
    applyShadeFromClientY(e.clientY);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
  };

  const handleFramePointerMove = (e: PointerEvent) => {
    const drag = dragShadeRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    applyShadeFromClientY(e.clientY);
  };

  const endShadeDrag = (e: PointerEvent) => {
    const drag = dragShadeRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    drag.active = false;
    setDraggingShade(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleShadeKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.15 : 0.05;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      onShadeChange(clamp(Math.round((clampedShade + step) * 100) / 100, 0, 1));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onShadeChange(clamp(Math.round((clampedShade - step) * 100) / 100, 0, 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onShadeChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onShadeChange(1);
    }
  };

  // Pure Mode: zero canvas, zero RAF, ultra-serene distraction-free instrument view
  if (viewMode === 'pure') {
    const pureProgressPct = clamp(telemetry.progress * 100, 0, 100);
    const flLabel =
      telemetry.altitudeFt >= 10_000
        ? `FL${Math.round(telemetry.altitudeFt / 100)}`
        : `${Math.round(telemetry.altitudeFt).toLocaleString()} FT`;
    return (
      <div class={`ff-window ff-window--pure ${compact ? 'ff-window--compact' : ''} ${className}`}>
        <div class="ff-pure">
          <div class="ff-pure__route">
            <span>{origin.iata}</span>
            <span class="ff-pure__arrow" aria-hidden="true">
              →
            </span>
            <span>{destination.iata}</span>
          </div>
          <div class="ff-pure__timer" aria-live="off">
            {formatRemaining(telemetry.remainingMs)}
          </div>
          <div
            class="ff-pure__progress-track"
            role="progressbar"
            aria-label="Flight progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pureProgressPct)}
          >
            <div
              class="ff-pure__progress-fill"
              style={{ width: `${pureProgressPct.toFixed(2)}%` }}
            />
          </div>
          <div class="ff-pure__meta">
            <span>{aircraft.shortName}</span>
            {registration && (
              <>
                <span class="ff-pure__sep" aria-hidden="true">·</span>
                <span>{registration}</span>
              </>
            )}
            <span class="ff-pure__sep" aria-hidden="true">·</span>
            <span class="ff-pure__phase">{formatPhase(telemetry.phase)}</span>
            <span class="ff-pure__sep" aria-hidden="true">·</span>
            <span>{flLabel}</span>
            <span class="ff-pure__sep" aria-hidden="true">·</span>
            <span>{Math.round(telemetry.groundSpeedKts)} KTS</span>
          </div>
        </div>
      </div>
    );
  }

  const shadePct = Math.round(clampedShade * 100);
  // Compute night takeoff/landing cabin dimming (matte surround + bezel trim)
  const localHourForDim = timeOfDay === 'auto' ? getLocalSolarHour(telemetry.position.lon) : 0;
  const currentSkyBoost = resolveSkyPalette(
    timeOfDay,
    localHourForDim,
    telemetry.altitudeFt,
    aircraft.isSupersonic
  ).lightBoost;
  const nightFactor = clamp((currentSkyBoost - 0.42) / 0.58, 0, 1);
  const isLowNightDimPhase =
    telemetry.phase === 'TAXI' ||
    telemetry.phase === 'LANDING' ||
    (telemetry.phase === 'TAKEOFF_CLIMB' && telemetry.altitudeFt < 10_000) ||
    (telemetry.phase === 'DESCENT' && telemetry.altitudeFt < 10_000);
  const isNightCabinDim = isLowNightDimPhase && nightFactor > 0.35;
  const nightDimBoost = isNightCabinDim
    ? lerp(0.18, 0.36, clamp((nightFactor - 0.35) / 0.65, 0, 1))
    : 0;
  // Subtle ambient dimming of the cabin surround as shade closes or cabin dims for night Ops
  const ambientDimOpacity = clamp(clampedShade * 0.48 + nightDimBoost, 0, 0.82).toFixed(2);

  const rootClasses = [
    'ff-window',
    `ff-window--${viewMode}`,
    compact ? 'ff-window--compact' : '',
    draggingShade ? 'ff-window--dragging-shade' : '',
    isNightCabinDim ? 'ff-window--night-dim' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div class={rootClasses}>
      <div class="ff-window__wall">
        <div
          class="ff-window__ambient-dim"
          style={{ opacity: ambientDimOpacity }}
          aria-hidden="true"
        />

        <div class="ff-window__bezel">
          <div class="ff-window__night-trim" aria-hidden="true" />
          <div
            ref={frameRef}
            class="ff-window__frame"
            role="slider"
            tabIndex={0}
            aria-label="Window shade"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shadePct}
            aria-valuetext={`${shadePct}% closed`}
            onPointerDown={handleFramePointerDown}
            onPointerMove={handleFramePointerMove}
            onPointerUp={endShadeDrag}
            onPointerCancel={endShadeDrag}
            onKeyDown={handleShadeKeyDown}
          >
            <canvas
              ref={canvasRef}
              class="ff-window__canvas"
              aria-label={`Cabin window view looking outside ${aircraft.shortName}`}
            />

            <div
              class="ff-window__shade"
              style={{ height: `${shadePct}%` }}
              aria-hidden="true"
            >
              <div class="ff-window__shade-handle">
                <div class="ff-window__shade-grip" />
              </div>
            </div>

            <div class="ff-window__glass-rim" aria-hidden="true" />
          </div>
        </div>
      </div>

      <div class="ff-window__shade-indicator" aria-hidden="true">
        SHADE {shadePct}%
      </div>
    </div>
  );
}
