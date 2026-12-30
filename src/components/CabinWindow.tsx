import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  Aircraft,
  CabinWindowProps,
  FlightPhase,
  FlightTelemetry,
  TimeOfDayMode,
} from '../types';
import './CabinWindow.css';

const FRAME_INTERVAL_MS = 1000 / 30; // Strict <= 30 FPS cap

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(lerp(a[0], b[0], t));
  const g = Math.round(lerp(a[1], b[1], t));
  const bl = Math.round(lerp(a[2], b[2], t));
  return `rgb(${r},${g},${bl})`;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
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

/* Pre-generated deterministic scene entities (zero GC churn per frame) */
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
  x: number; // 0..1 normalized wrapping lane
  y: number; // 0..1 depth offset inside cloud band
  w: number; // relative width
  h: number; // relative height
  layer: 0 | 1 | 2; // 0 = far, 1 = mid, 2 = near
  shade: number;
}

interface CityLight {
  x: number; // 0..1 wrapping
  depth: number; // 0 (horizon) .. 1 (near)
  size: number;
  warm: boolean;
  alpha: number;
}

interface CityBlock {
  x: number; // normalized wrapping lane
  depth: number; // 0.05..0.96 perspective depth
  w: number;
  h: number;
  tone: 0 | 1 | 2; // 0 = sodium amber, 1 = warm white, 2 = cool LED white
  alpha: number;
}

interface CityArterial {
  width: number;
  alpha: number;
}

const STARS: StarDef[] = (() => {
  const rnd = seeded(4207);
  const out: StarDef[] = [];
  for (let i = 0; i < 64; i++) {
    out.push({
      x: rnd(),
      y: rnd() * 0.62,
      r: rnd() > 0.85 ? 1.5 : rnd() > 0.45 ? 1.0 : 0.75,
      baseAlpha: 0.25 + rnd() * 0.65,
      phase: rnd() * Math.PI * 2,
      speed: 0.8 + rnd() * 1.9,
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
        x: (i / count) + (rnd() - 0.5) * (0.65 / count),
        y: layer === 0 ? rnd() * 0.22 : layer === 1 ? 0.16 + rnd() * 0.34 : 0.44 + rnd() * 0.45,
        w: layer === 0 ? 0.18 + rnd() * 0.14 : layer === 1 ? 0.22 + rnd() * 0.18 : 0.28 + rnd() * 0.22,
        h: layer === 0 ? 0.045 + rnd() * 0.03 : layer === 1 ? 0.065 + rnd() * 0.045 : 0.095 + rnd() * 0.055,
        layer,
        shade: 0.86 + rnd() * 0.14,
      });
    }
  }
  return out;
})();

const CITY_LIGHTS: CityLight[] = (() => {
  const rnd = seeded(8831);
  const out: CityLight[] = [];
  for (let i = 0; i < 86; i++) {
    out.push({
      x: rnd(),
      depth: Math.pow(rnd(), 0.72),
      size: 0.8 + rnd() * 1.6,
      warm: rnd() > 0.28,
      alpha: 0.35 + rnd() * 0.65,
    });
  }
  return out;
})();

const CITY_ARTERIALS: CityArterial[] = (() => {
  const out: CityArterial[] = [];
  const count = 13;
  for (let i = 0; i < count; i++) {
    out.push({
      width: i % 3 === 0 ? 1.35 : 0.85,
      alpha: i % 3 === 0 ? 0.48 : 0.28,
    });
  }
  return out;
})();

const CITY_CROSS_COUNT = 9;

const CITY_BLOCKS: CityBlock[] = (() => {
  const rnd = seeded(7331);
  const out: CityBlock[] = [];
  // Clustered urban neighborhoods aligned near arterial corridors
  const clusters = [
    { cx: 0.16, cz: 0.38, spreadX: 0.14, spreadZ: 0.24, count: 28 },
    { cx: 0.48, cz: 0.52, spreadX: 0.22, spreadZ: 0.3, count: 44 },
    { cx: 0.82, cz: 0.44, spreadX: 0.16, spreadZ: 0.25, count: 30 },
    { cx: 0.32, cz: 0.76, spreadX: 0.26, spreadZ: 0.18, count: 26 },
    { cx: 0.72, cz: 0.78, spreadX: 0.22, spreadZ: 0.16, count: 24 },
  ];
  for (const c of clusters) {
    for (let i = 0; i < c.count; i++) {
      const r = rnd();
      out.push({
        x: c.cx + (rnd() + rnd() - 1) * c.spreadX,
        depth: clamp(c.cz + (rnd() + rnd() - 1) * c.spreadZ, 0.05, 0.96),
        w: 1.0 + rnd() * 2.1,
        h: 0.7 + rnd() * 1.1,
        tone: r < 0.52 ? 0 : r < 0.82 ? 1 : 2,
        alpha: 0.32 + rnd() * 0.62,
      });
    }
  }
  return out;
})();

/* Natural aviation sky palettes — muted, realistic, zero neon/rainbow */
interface SkyPalette {
  zenith: [number, number, number];
  mid: [number, number, number];
  horizon: [number, number, number];
  ground: [number, number, number];
  cloudTop: [number, number, number];
  cloudBase: [number, number, number];
  sunAlpha: number;
  sunColor: [number, number, number];
  sunY: number; // relative to horizon (0 = at horizon, negative = above)
  moonAlpha: number;
  starAlpha: number;
  cityAlpha: number;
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
    ground: [22, 24, 30],
    cloudTop: [192, 160, 142],
    cloudBase: [56, 62, 78],
    sunAlpha: 0.82,
    sunColor: [244, 194, 134],
    sunY: -0.04,
    moonAlpha: 0.0,
    starAlpha: 0.22,
    cityAlpha: 0.62,
    wingLight: [164, 152, 146],
    wingMid: [96, 98, 108],
    wingDark: [44, 48, 58],
    edgeTint: [232, 184, 142],
  },
  day: {
    zenith: [38, 66, 108],
    mid: [82, 120, 164],
    horizon: [168, 188, 206],
    ground: [42, 49, 58],
    cloudTop: [218, 224, 232],
    cloudBase: [118, 130, 148],
    sunAlpha: 0.68,
    sunColor: [248, 242, 224],
    sunY: -0.34,
    moonAlpha: 0.0,
    starAlpha: 0.0,
    cityAlpha: 0.0,
    wingLight: [204, 210, 218],
    wingMid: [134, 142, 154],
    wingDark: [64, 72, 84],
    edgeTint: [236, 240, 246],
  },
  golden: {
    zenith: [28, 42, 72],
    mid: [86, 88, 110],
    horizon: [212, 148, 92],
    ground: [24, 23, 28],
    cloudTop: [214, 168, 128],
    cloudBase: [68, 64, 78],
    sunAlpha: 0.9,
    sunColor: [245, 197, 66],
    sunY: -0.06,
    moonAlpha: 0.0,
    starAlpha: 0.14,
    cityAlpha: 0.54,
    wingLight: [188, 164, 138],
    wingMid: [108, 100, 102],
    wingDark: [48, 46, 54],
    edgeTint: [242, 196, 122],
  },
  night: {
    zenith: [7, 10, 16],
    mid: [14, 20, 32],
    horizon: [26, 34, 48],
    ground: [9, 11, 14],
    cloudTop: [34, 42, 56],
    cloudBase: [12, 15, 22],
    sunAlpha: 0.0,
    sunColor: [245, 197, 66],
    sunY: 0.2,
    moonAlpha: 0.85,
    starAlpha: 0.92,
    cityAlpha: 0.95,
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
    cloudTop: lerpRgb(a.cloudTop, b.cloudTop, t),
    cloudBase: lerpRgb(a.cloudBase, b.cloudBase, t),
    sunAlpha: lerp(a.sunAlpha, b.sunAlpha, t),
    sunColor: lerpRgb(a.sunColor, b.sunColor, t),
    sunY: lerp(a.sunY, b.sunY, t),
    moonAlpha: lerp(a.moonAlpha, b.moonAlpha, t),
    starAlpha: lerp(a.starAlpha, b.starAlpha, t),
    cityAlpha: lerp(a.cityAlpha, b.cityAlpha, t),
    wingLight: lerpRgb(a.wingLight, b.wingLight, t),
    wingMid: lerpRgb(a.wingMid, b.wingMid, t),
    wingDark: lerpRgb(a.wingDark, b.wingDark, t),
    edgeTint: lerpRgb(a.edgeTint, b.edgeTint, t),
  };
}

/** Resolve atmospheric sky palette from TimeOfDayMode and local solar longitude */
function resolveSkyPalette(mode: TimeOfDayMode, lon: number, altitudeFt: number, isSupersonic?: boolean): SkyPalette {
  let base: SkyPalette;
  if (mode !== 'auto') {
    base = SKY_PRESETS[mode];
  } else {
    const now = new Date();
    const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60;
    const localHour = ((utcHours + lon / 15) % 24 + 24) % 24;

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

  // Subtle high-altitude stratosphere darkening (stronger for Concorde at FL550+)
  const altRatio = clamp(altitudeFt / (isSupersonic ? 60000 : 42000), 0, 1);
  if (altRatio < 0.25) return base;
  const darkAmt = (altRatio - 0.25) * (isSupersonic ? 0.55 : 0.26);
  return {
    ...base,
    zenith: lerpRgb(base.zenith, [6, 9, 16], darkAmt),
    mid: lerpRgb(base.mid, [18, 28, 48], darkAmt * 0.55),
    starAlpha: clamp(base.starAlpha + (isSupersonic ? altRatio * 0.45 : altRatio * 0.14), 0, 1),
  };
}

/** Render realistic under-wing engine nacelle with optional chevron sawtooth edge */
function drawEngineNacelle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette,
  chevron = false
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
    // Signature scalloped chevron aft cowling (B787-9 / B777-300ER / B747-8)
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

  // Subtle front intake metallic lip
  ctx.beginPath();
  ctx.ellipse(-25, 5.5, 4.2, 9.6, 0, 0, Math.PI * 2);
  ctx.fillStyle = lerpColor([16, 18, 24], sky.wingDark, 0.25);
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.4);
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.restore();
}

/** Render ATR 72-600 outboard turboprop nacelle + spinning propeller blur disc */
function drawTurbopropNacelle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette,
  timeSec: number,
  rpmFrac: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Under-high-wing sleek long turboprop nacelle
  ctx.beginPath();
  ctx.moveTo(-26, -6);
  ctx.quadraticCurveTo(0, -10, 26, -4);
  ctx.lineTo(42, 3);
  ctx.lineTo(38, 10);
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

  // Spinning propeller blur disc (smoothly animated within 30 FPS budget, zero shadowBlur)
  const discX = -32;
  const discY = 2;
  const discRx = 7.5;
  const discRy = 44;

  // Soft translucent prop disc sweep
  ctx.beginPath();
  ctx.ellipse(discX, discY, discRx, discRy, -0.06, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${Math.round(sky.edgeTint[0])},${Math.round(sky.edgeTint[1])},${Math.round(sky.edgeTint[2])},${(0.08 + rpmFrac * 0.08).toFixed(2)})`;
  ctx.fill();
  ctx.strokeStyle = `rgba(${Math.round(sky.edgeTint[0])},${Math.round(sky.edgeTint[1])},${Math.round(sky.edgeTint[2])},${(0.16 + rpmFrac * 0.1).toFixed(2)})`;
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // Rotating subtle blade sweep streaks (6-blade ATR 72-600 propeller cue)
  const spinAngle = rpmFrac > 0.02 ? timeSec * (14 + rpmFrac * 18) : 0.4;
  ctx.save();
  ctx.translate(discX, discY);
  ctx.rotate(-0.06);
  ctx.scale(discRx / discRy, 1);
  const bladeCount = 6;
  const bladeAlpha = rpmFrac > 0.1 ? 0.22 : 0.55;
  for (let i = 0; i < bladeCount; i++) {
    const a = spinAngle + (i / bladeCount) * Math.PI * 2;
    const bx = Math.cos(a) * discRy;
    const by = Math.sin(a) * discRy;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(bx, by);
    ctx.strokeStyle =
      rpmFrac > 0.1
        ? `rgba(${Math.round(sky.wingLight[0])},${Math.round(sky.wingLight[1])},${Math.round(sky.wingLight[2])},${bladeAlpha.toFixed(2)})`
        : `rgba(24,28,34,${bladeAlpha.toFixed(2)})`;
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

/** Draw aircraft-specific wing silhouette differentiating all 8 fleet aircraft */
function drawWing(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  aircraft: Aircraft,
  sky: SkyPalette,
  vibY: number,
  timeSec: number,
  rpmFrac: number
): void {
  const id = aircraft.id;
  const style = aircraft.wingletStyle;
  const isDelta = id === 'concorde' || style === 'delta';
  const isHighStraight = id === 'atr72-600' || style === 'straight';
  const isQuad = id === 'b747-8' || aircraft.engineCount === 4;
  const isChevronTwin = id === 'b787-9' || id === 'b777-300er';
  const isScimitar = id === 'a350-900' || id === 'g650' || style === 'blended';
  const isSharklet = !isScimitar && (id === 'a320neo' || style === 'sharklet');
  const isRaked = !isDelta && !isHighStraight && (isQuad || isChevronTwin || style === 'raked');
  const hasUnderwingNacelle = !isDelta && !isHighStraight && id !== 'g650';

  ctx.save();
  ctx.translate(0, vibY);

  // Subtle leading-to-trailing wing surface gradient
  const wingGrad = ctx.createLinearGradient(0, isHighStraight ? h * 0.34 : h * 0.48, w * 0.78, h * 0.92);
  wingGrad.addColorStop(0, lerpColor(sky.wingLight, sky.edgeTint, 0.28));
  wingGrad.addColorStop(0.55, lerpColor(sky.wingMid, sky.wingLight, 0.22));
  wingGrad.addColorStop(1, lerpColor(sky.wingDark, sky.wingMid, 0.32));

  // Window-seat perspective geometry per aircraft class
  const tipX = isDelta
    ? w * 0.87
    : isRaked
      ? w * 0.86
      : isHighStraight
        ? w * 0.82
        : isScimitar
          ? w * 0.81
          : w * 0.79;
  const tipY = isDelta
    ? h * 0.61
    : isHighStraight
      ? h * 0.38
      : isChevronTwin
        ? h * 0.525 // visible upward wing flex on 787-9 / 777-300ER
        : isScimitar
          ? h * 0.55
          : h * 0.56;

  // Under-wing engine nacelle(s) drawn behind/under the wing edge
  if (hasUnderwingNacelle) {
    if (isQuad) {
      // Boeing 747-8: unmistakable inboard + outboard visible quad-engine pods
      drawEngineNacelle(ctx, w * 0.29, h * 0.745, Math.min(w, h) / 330, sky, true);
      drawEngineNacelle(ctx, w * 0.535, h * 0.655, Math.min(w, h) / 465, sky, true);
    } else if (isChevronTwin) {
      // B787-9 / B777-300ER: large scalloped chevron turbofan
      const scaleDiv = id === 'b777-300er' ? 285 : 305;
      drawEngineNacelle(ctx, w * 0.34, h * 0.73, Math.min(w, h) / scaleDiv, sky, true);
    } else if (id === 'a350-900') {
      drawEngineNacelle(ctx, w * 0.34, h * 0.725, Math.min(w, h) / 305, sky, false);
    } else {
      drawEngineNacelle(ctx, w * 0.35, h * 0.725, Math.min(w, h) / 320, sky, false);
    }
  }

  // Main wing body polygon
  ctx.beginPath();
  if (isDelta) {
    // Concorde sweeping ogival delta wing
    ctx.moveTo(-w * 0.05, h * 1.05);
    ctx.lineTo(-w * 0.05, h * 0.69);
    ctx.bezierCurveTo(w * 0.24, h * 0.64, w * 0.54, h * 0.585, tipX, tipY);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.036);
    ctx.quadraticCurveTo(w * 0.56, h * 0.82, w * 0.2, h * 1.08);
    ctx.closePath();
  } else if (isHighStraight) {
    // ATR 72-600 high-wing straight-wing profile seated near top-third of cabin window
    ctx.moveTo(-w * 0.05, h * 0.54);
    ctx.lineTo(-w * 0.05, h * 0.34);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX + w * 0.015, tipY + h * 0.042);
    ctx.lineTo(w * 0.16, h * 0.56);
    ctx.closePath();
  } else if (isChevronTwin) {
    // Flexed graceful crescent wing with dramatic swept raked wingtip
    ctx.moveTo(-w * 0.05, h * 1.04);
    ctx.lineTo(-w * 0.05, h * 0.65);
    ctx.quadraticCurveTo(w * 0.36, h * 0.61, w * 0.69, h * 0.565);
    ctx.lineTo(tipX, tipY - h * 0.022);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.002);
    ctx.lineTo(w * 0.72, h * 0.615);
    ctx.quadraticCurveTo(w * 0.44, h * 0.78, w * 0.19, h * 1.06);
    ctx.closePath();
  } else if (isRaked) {
    // B747-8 broad swept wing with raked wingtip
    ctx.moveTo(-w * 0.05, h * 1.04);
    ctx.lineTo(-w * 0.05, h * 0.64);
    ctx.lineTo(w * 0.68, h * 0.585);
    ctx.lineTo(tipX, tipY - h * 0.016);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.008);
    ctx.lineTo(w * 0.71, h * 0.625);
    ctx.lineTo(w * 0.2, h * 1.06);
    ctx.closePath();
  } else if (isScimitar) {
    // A350-900 / G650 sleek curved swept wing
    ctx.moveTo(-w * 0.05, h * 1.05);
    ctx.lineTo(-w * 0.05, h * 0.64);
    ctx.quadraticCurveTo(w * 0.42, h * 0.6, tipX, tipY);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.026);
    ctx.quadraticCurveTo(w * 0.48, h * 0.79, w * 0.21, h * 1.06);
    ctx.closePath();
  } else {
    // A320neo crisp swept narrowbody wing
    ctx.moveTo(-w * 0.05, h * 1.05);
    ctx.lineTo(-w * 0.05, h * 0.63);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.028);
    ctx.lineTo(w * 0.22, h * 1.06);
    ctx.closePath();
  }

  ctx.fillStyle = wingGrad;
  ctx.fill();

  // Leading-edge specular highlight strip
  ctx.beginPath();
  if (isDelta) {
    ctx.moveTo(-w * 0.04, h * 0.69);
    ctx.bezierCurveTo(w * 0.24, h * 0.64, w * 0.54, h * 0.585, tipX, tipY);
  } else if (isHighStraight) {
    ctx.moveTo(-w * 0.04, h * 0.34);
    ctx.lineTo(tipX, tipY);
  } else if (isChevronTwin) {
    ctx.moveTo(-w * 0.04, h * 0.65);
    ctx.quadraticCurveTo(w * 0.36, h * 0.61, w * 0.69, h * 0.565);
    ctx.lineTo(tipX, tipY - h * 0.022);
  } else if (isRaked) {
    ctx.moveTo(-w * 0.04, h * 0.64);
    ctx.lineTo(w * 0.68, h * 0.585);
    ctx.lineTo(tipX, tipY - h * 0.016);
  } else if (isScimitar) {
    ctx.moveTo(-w * 0.04, h * 0.64);
    ctx.quadraticCurveTo(w * 0.42, h * 0.6, tipX, tipY);
  } else {
    ctx.moveTo(-w * 0.04, h * 0.63);
    ctx.lineTo(tipX, tipY);
  }
  ctx.strokeStyle = lerpColor(sky.edgeTint, [255, 255, 255], 0.18);
  ctx.lineWidth = Math.max(1.2, h * 0.0045);
  ctx.stroke();

  // Panel seam lines, slat seams, elevon lines & flap track fairings
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.25);
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = 0.48;
  if (isDelta) {
    // Concorde elevon seams along trailing edge
    for (const frac of [0.22, 0.42, 0.62]) {
      ctx.beginPath();
      ctx.moveTo(w * frac, h * lerp(0.65, 0.60, frac));
      ctx.lineTo(w * (frac + 0.08), h * lerp(0.96, 0.71, frac));
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(w * 0.17, h * 0.96);
    ctx.quadraticCurveTo(w * 0.54, h * 0.76, tipX + w * 0.01, tipY + h * 0.025);
    ctx.stroke();
  } else if (isHighStraight) {
    // Straight wing panel seam + aileron hinge line
    ctx.beginPath();
    ctx.moveTo(-w * 0.02, h * 0.47);
    ctx.lineTo(tipX + w * 0.005, tipY + h * 0.032);
    ctx.stroke();
  } else {
    // Spar / flap line
    ctx.beginPath();
    ctx.moveTo(-w * 0.02, h * 0.74);
    ctx.lineTo(tipX - w * 0.01, tipY + h * 0.016);
    ctx.stroke();

    // Slat line cues along leading edge (prominent on A320neo & twinjets)
    if (isSharklet || isScimitar || isChevronTwin) {
      ctx.beginPath();
      ctx.moveTo(w * 0.04, h * 0.66);
      ctx.lineTo(tipX * 0.82, tipY + h * 0.028);
      ctx.stroke();
      for (const s of [0.16, 0.34, 0.52, 0.68]) {
        const sx = lerp(w * 0.0, tipX, s);
        const sy = lerp(h * 0.64, tipY, s);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + w * 0.012, sy + h * 0.035);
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

  // ATR 72-600 outboard turboprop nacelle + spinning propeller blur disc drawn in front of wing edge
  if (isHighStraight) {
    drawTurbopropNacelle(ctx, w * 0.38, h * 0.505, Math.min(w, h) / 290, sky, timeSec, rpmFrac);
  }

  // Distinct winglet geometries
  let navX = tipX + w * 0.01;
  let navY = tipY + h * 0.008;

  if (isSharklet) {
    // Tall smoothly swept A320neo sharklet
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.028, tipY + h * 0.006);
    ctx.quadraticCurveTo(tipX + w * 0.008, tipY - h * 0.02, tipX + w * 0.034, tipY - h * 0.14);
    ctx.lineTo(tipX + w * 0.044, tipY - h * 0.132);
    ctx.quadraticCurveTo(tipX + w * 0.032, tipY - h * 0.01, tipX + w * 0.018, tipY + h * 0.028);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, [245, 197, 66], 0.06);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.5);
    ctx.lineWidth = 0.95;
    ctx.stroke();
    navX = tipX + w * 0.024;
    navY = tipY + h * 0.004;
  } else if (isScimitar) {
    // A350-900 / G650 sweeping curved blended scimitar winglet curving smoothly upward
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
    navX = tipX + w * 0.02;
    navY = tipY + h * 0.005;
  } else if (isHighStraight) {
    // Classic clean flat wingtip fairing
    ctx.beginPath();
    ctx.ellipse(tipX + w * 0.01, tipY + h * 0.02, w * 0.011, h * 0.022, -0.25, 0, Math.PI * 2);
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.4);
    ctx.fill();
    navX = tipX + w * 0.016;
    navY = tipY + h * 0.018;
  } else if (isRaked) {
    // Sharp raked tip accent strip
    ctx.beginPath();
    ctx.moveTo(w * 0.69, h * (isChevronTwin ? 0.565 : 0.585));
    ctx.lineTo(tipX, tipY - h * (isChevronTwin ? 0.022 : 0.016));
    ctx.lineTo(tipX + w * 0.018, tipY);
    ctx.strokeStyle = lerpColor(sky.edgeTint, [255, 255, 255], 0.25);
    ctx.lineWidth = 1.1;
    ctx.stroke();
    navX = tipX + w * 0.018;
    navY = tipY - h * 0.004;
  } else if (isDelta) {
    // Slim Concorde wingtip fence/nav pod
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.004, tipY);
    ctx.lineTo(tipX + w * 0.024, tipY + h * 0.032);
    ctx.lineTo(tipX + w * 0.016, tipY + h * 0.04);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingDark, 0);
    ctx.fill();
    navX = tipX + w * 0.008;
    navY = tipY + h * 0.006;
  }

  // Subtle port navigation light (dim aviation red) + periodic crisp white strobe flash
  const nightBoost = clamp(sky.starAlpha * 0.7 + 0.3, 0.3, 1);
  ctx.beginPath();
  ctx.arc(navX, navY, 1.8, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(217, 83, 79, ${(0.7 * nightBoost).toFixed(2)})`;
  ctx.fill();

  const strobeCycle = timeSec % 2.4;
  if (strobeCycle < 0.08 || (strobeCycle > 0.16 && strobeCycle < 0.22)) {
    ctx.beginPath();
    ctx.arc(navX + 1.5, navY, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(234, 236, 239, ${(0.75 * nightBoost).toFixed(2)})`;
    ctx.fill();
  }

  ctx.restore();
}

export function CabinWindow({
  aircraft,
  origin,
  destination,
  telemetry,
  viewMode,
  timeOfDay,
  shadeLevel,
  onShadeChange,
  paused = false,
  compact = false,
  className = '',
}: CabinWindowProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const rafRef = useRef<number | null>(null);
  const lastDrawRef = useRef<number>(0);
  const animTimeRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const dragShadeRef = useRef<{ active: boolean; pointerId: number }>({
    active: false,
    pointerId: -1,
  });

  const [draggingShade, setDraggingShade] = useState(false);

  const clampedShade = clamp(shadeLevel, 0, 1);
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
  };

  function drawScene(simTimeSec: number): void {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    const sky = resolveSkyPalette(
      p.timeOfDay,
      tel.position.lon,
      tel.altitudeFt,
      p.aircraft.isSupersonic
    );

    const cruiseAlt = Math.max(10000, p.aircraft.cruiseAltitudeFt);
    const altFrac = clamp(tel.altitudeFt / cruiseAlt, 0, 1);

    // Horizon position shifts subtly with pitch during takeoff/climb/descent/landing
    let horizonFrac = 0.56;
    if (tel.phase === 'TAKEOFF_CLIMB') {
      horizonFrac = lerp(0.62, 0.54, tel.phaseProgress);
    } else if (tel.phase === 'CRUISE') {
      horizonFrac = 0.53;
    } else if (tel.phase === 'DESCENT') {
      horizonFrac = lerp(0.53, 0.60, tel.phaseProgress);
    } else if (tel.phase === 'LANDING') {
      horizonFrac = lerp(0.60, 0.57, tel.phaseProgress);
    } else if (tel.phase === 'BOARDING' || tel.phase === 'TAXI' || tel.phase === 'ARRIVED') {
      horizonFrac = 0.59;
    }
    const horizonY = h * horizonFrac;

    // 1. Atmospheric sky gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY + h * 0.04);
    skyGrad.addColorStop(0, lerpColor(sky.zenith, sky.zenith, 0));
    skyGrad.addColorStop(0.58, lerpColor(sky.mid, sky.mid, 0));
    skyGrad.addColorStop(1, lerpColor(sky.horizon, sky.horizon, 0));
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. Twinkling stars at night / twilight / high altitude
    if (sky.starAlpha > 0.02) {
      for (let i = 0; i < STARS.length; i++) {
        const s = STARS[i];
        const sx = s.x * w;
        const sy = s.y * horizonY * 1.15;
        const twinkle = 0.72 + 0.28 * Math.sin(simTimeSec * s.speed + s.phase);
        const alpha = s.baseAlpha * sky.starAlpha * twinkle * (1 - clamp((sy / horizonY) * 0.65, 0, 0.85));
        if (alpha < 0.03) continue;
        ctx.fillStyle = `rgba(234, 236, 239, ${alpha.toFixed(2)})`;
        ctx.fillRect(sx, sy, s.r, s.r);
      }
    }

    // 3. Subtle realistic sun or moon disk
    if (sky.sunAlpha > 0.04) {
      const sunX = w * 0.62;
      const sunY = horizonY + h * sky.sunY;
      const haloR = Math.min(w, h) * 0.34;
      const halo = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, haloR);
      halo.addColorStop(
        0,
        `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${(sky.sunAlpha * 0.65).toFixed(2)})`
      );
      halo.addColorStop(
        0.2,
        `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${(sky.sunAlpha * 0.22).toFixed(2)})`
      );
      halo.addColorStop(1, 'rgba(245, 197, 66, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(sunX, sunY, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(sunX, sunY, Math.max(6, Math.min(w, h) * 0.028), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${sky.sunAlpha.toFixed(2)})`;
      ctx.fill();
    }

    if (sky.moonAlpha > 0.04) {
      const moonX = w * 0.7;
      const moonY = h * 0.22;
      const mr = Math.max(6, Math.min(w, h) * 0.026);
      ctx.save();
      ctx.beginPath();
      ctx.arc(moonX, moonY, mr, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(216, 222, 232, ${sky.moonAlpha.toFixed(2)})`;
      ctx.fill();
      // Subtle crescent cutout matching night zenith
      ctx.beginPath();
      ctx.arc(moonX - mr * 0.36, moonY - mr * 0.14, mr * 0.88, 0, Math.PI * 2);
      ctx.fillStyle = lerpColor(sky.zenith, sky.mid, 0.25);
      ctx.fill();
      ctx.restore();
    }

    // 4. Lower ground / earth curvature plane
    const curvatureDrop = altFrac * h * 0.025;
    const groundGrad = ctx.createLinearGradient(0, horizonY - curvatureDrop, 0, h);
    groundGrad.addColorStop(0, lerpColor(sky.horizon, sky.ground, 0.55));
    groundGrad.addColorStop(0.28, lerpColor(sky.ground, sky.cloudBase, 0.18));
    groundGrad.addColorStop(1, lerpColor(sky.ground, [8, 10, 14], 0.35));

    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, horizonY + curvatureDrop);
    ctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Subtle horizon atmospheric limb hairline
    ctx.beginPath();
    ctx.moveTo(0, horizonY + curvatureDrop);
    ctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
    ctx.strokeStyle = lerpColor(sky.horizon, sky.edgeTint, 0.35);
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 5. Perspective urban city-light grid & runway approach lights during low-altitude phases
    const groundScroll =
      tel.phase === 'TAXI'
        ? simTimeSec * 0.035
        : tel.phase === 'TAKEOFF_CLIMB'
          ? simTimeSec * 0.13
          : tel.phase === 'DESCENT' || tel.phase === 'LANDING'
            ? simTimeSec * 0.11
            : tel.phase === 'CRUISE'
              ? simTimeSec * 0.014
              : 0;

    if (sky.cityAlpha > 0.05) {
      const groundH = h - horizonY;
      const isLowAltPhase =
        tel.phase === 'BOARDING' ||
        tel.phase === 'TAXI' ||
        tel.phase === 'LANDING' ||
        tel.phase === 'ARRIVED' ||
        ((tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'DESCENT') && tel.altitudeFt < 14000);

      // Perspective urban grid fades smoothly into atmospheric haze from 0 -> 14,000 ft
      if (isLowAltPhase) {
        const lowAltRatio = clamp(tel.altitudeFt / 14000, 0, 1);
        const gridFade = Math.pow(1 - lowAltRatio, 0.9);
        const gridAlpha = sky.cityAlpha * gridFade;
        const vpX = w * 0.5;
        const zoomScale = lerp(1.0, 0.44, lowAltRatio);

        // Warm sodium-amber perspective arterial avenues radiating from horizon vanishing point
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, horizonY, w, groundH);
        ctx.clip();

        const artCount = CITY_ARTERIALS.length;
        const artStep = 2.4 / (artCount - 1);
        const artShift = (groundScroll * 1.1) % 1;
        for (let i = 0; i < artCount; i++) {
          const art = CITY_ARTERIALS[i];
          const u = -1.2 + (i - artShift) * artStep;
          const topX = vpX + u * w * 0.14 * zoomScale;
          const botX = vpX + u * w * 1.02 * zoomScale;
          const edgeFade = 1 - clamp((Math.abs(u) - 0.85) / 0.45, 0, 1);
          ctx.beginPath();
          ctx.moveTo(topX, horizonY + 1);
          ctx.lineTo(botX, h);
          ctx.strokeStyle = `rgba(240, 178, 84, ${(art.alpha * gridAlpha * edgeFade).toFixed(2)})`;
          ctx.lineWidth = art.width * lerp(1, 0.55, lowAltRatio);
          ctx.stroke();
        }

        // Seamless perspective cross-street depth bands receding gently across the ground plane
        const streetShift = (groundScroll * 0.85) % 1;
        for (let i = 0; i < CITY_CROSS_COUNT; i++) {
          const d = clamp((i + streetShift) / CITY_CROSS_COUNT, 0.04, 0.98);
          const sy = horizonY + Math.pow(d, 1.45) * groundH;
          const alpha = (0.12 + d * 0.28) * gridAlpha;
          ctx.beginPath();
          ctx.moveTo(0, sy);
          ctx.lineTo(w, sy);
          ctx.strokeStyle = `rgba(232, 184, 104, ${alpha.toFixed(2)})`;
          ctx.lineWidth = (0.6 + d * 0.7) * lerp(1, 0.6, lowAltRatio);
          ctx.stroke();
        }

        // Clustered residential & commercial warm-white/amber city blocks
        for (let i = 0; i < CITY_BLOCKS.length; i++) {
          const b = CITY_BLOCKS[i];
          const depth = b.depth;
          const speedMult = 0.28 + depth * 1.15;
          const rawX = (((b.x - groundScroll * speedMult) % 1) + 1) % 1;
          const lx = vpX + (rawX - 0.5) * w * zoomScale * 1.18;
          const ly = horizonY + Math.pow(depth, 1.25) * groundH * 0.96;
          if (lx < -8 || lx > w + 8) continue;
          const bw = b.w * (0.55 + depth * 1.35) * lerp(1, 0.48, lowAltRatio);
          const bh = b.h * (0.5 + depth * 1.05) * lerp(1, 0.48, lowAltRatio);
          const alpha = b.alpha * gridAlpha * (0.28 + depth * 0.72);
          if (b.tone === 0) {
            ctx.fillStyle = `rgba(240, 185, 90, ${alpha.toFixed(2)})`;
          } else if (b.tone === 1) {
            ctx.fillStyle = `rgba(245, 216, 155, ${(alpha * 0.9).toFixed(2)})`;
          } else {
            ctx.fillStyle = `rgba(220, 226, 236, ${(alpha * 0.72).toFixed(2)})`;
          }
          ctx.fillRect(lx, ly, bw, bh);
        }

        // Atmospheric horizon haze veil fading distant city grid naturally into the horizon
        const hazeGrad = ctx.createLinearGradient(0, horizonY, 0, horizonY + groundH * 0.34);
        hazeGrad.addColorStop(
          0,
          `rgba(${Math.round(sky.horizon[0])},${Math.round(sky.horizon[1])},${Math.round(sky.horizon[2])},${(0.42 + lowAltRatio * 0.35).toFixed(2)})`
        );
        hazeGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = hazeGrad;
        ctx.fillRect(0, horizonY, w, groundH * 0.34);
        ctx.restore();
      } else {
        // High-altitude muted distant city glow dots
        const baseAlpha = sky.cityAlpha * (tel.phase === 'CRUISE' ? 0.24 : 0.42);
        for (let i = 0; i < CITY_LIGHTS.length; i++) {
          const cl = CITY_LIGHTS[i];
          const depth = cl.depth;
          const speedMult = 0.25 + depth * 1.1;
          const lx = ((((cl.x - groundScroll * speedMult) % 1) + 1) % 1) * w;
          const ly = horizonY + depth * groundH * 0.94;
          const dotSize = cl.size * (0.55 + depth * 0.95) * (1 - altFrac * 0.45);
          const alpha = cl.alpha * baseAlpha * (0.25 + depth * 0.75);
          ctx.fillStyle = cl.warm
            ? `rgba(240, 198, 108, ${alpha.toFixed(2)})`
            : `rgba(220, 226, 236, ${(alpha * 0.8).toFixed(2)})`;
          ctx.fillRect(lx, ly, dotSize, dotSize);
        }
      }
    }

    // Receding perspective runway edge & approach lights during ground / takeoff / final approach
    if (
      tel.phase === 'TAXI' ||
      tel.phase === 'TAKEOFF_CLIMB' ||
      tel.phase === 'DESCENT' ||
      tel.phase === 'LANDING' ||
      tel.phase === 'BOARDING' ||
      tel.phase === 'ARRIVED'
    ) {
      let runwayFade = 0;
      if (tel.phase === 'TAXI' || tel.phase === 'BOARDING' || tel.phase === 'ARRIVED') {
        runwayFade = 0.72;
      } else if (tel.phase === 'TAKEOFF_CLIMB') {
        runwayFade = tel.altitudeFt < 5500 ? 1 - clamp(tel.altitudeFt / 5500, 0, 1) : 0;
      } else if (tel.phase === 'DESCENT') {
        runwayFade = tel.altitudeFt < 4500 ? 1 - clamp(tel.altitudeFt / 4500, 0, 1) : 0;
      } else if (tel.phase === 'LANDING') {
        runwayFade = clamp(0.35 + tel.phaseProgress * 0.65, 0.35, 1);
      }

      if (runwayFade > 0.04) {
        const groundH = h - horizonY;
        const rwyBoost = clamp(sky.cityAlpha * 0.7 + 0.3, 0.35, 1);
        const effAlpha = runwayFade * rwyBoost;
        const scrollShift =
          tel.phase === 'TAXI' || tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'LANDING' || tel.phase === 'DESCENT'
            ? (simTimeSec * 2.4) % 1
            : 0;
        const lightCount = 12;

        // Perspective receding runway approach centerline & edge pairs
        for (let i = 0; i < lightCount; i++) {
          const depth = clamp(((i + scrollShift) / lightCount), 0.06, 0.98);
          const py = horizonY + Math.pow(depth, 1.45) * groundH * 0.78;
          const halfSpread = w * lerp(0.02, 0.24, depth);
          const sz = lerp(1.1, 2.8, depth);
          const a = effAlpha * lerp(0.18, 0.85, depth);
          // Port & starboard runway edge lights (amber / crisp warm white)
          ctx.fillStyle = `rgba(245, 197, 66, ${a.toFixed(2)})`;
          ctx.fillRect(w * 0.5 - halfSpread, py, sz, sz * 0.75);
          ctx.fillRect(w * 0.5 + halfSpread, py, sz, sz * 0.75);
          // Centerline approach strobe cues
          if (i % 2 === 0) {
            ctx.fillStyle = `rgba(234, 236, 239, ${(a * 0.68).toFixed(2)})`;
            ctx.fillRect(w * 0.5 - sz * 0.5, py, sz * 0.9, sz * 0.65);
          }
        }
      }
    }

    // 6. Layered parallax clouds (recedes below aircraft during cruise, above/around during climb/descent)
    const cloudBandTop = lerp(horizonY - h * 0.16, horizonY + h * 0.015, clamp(altFrac * 1.15, 0, 1));
    const cloudBandHeight = lerp(h * 0.16, h * 0.44, altFrac);
    const cloudSpeedBase =
      tel.phase === 'CRUISE' ? 0.036 : tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'DESCENT' ? 0.06 : 0.008;

    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i];
      const layerSpeed = cloudSpeedBase * (c.layer === 0 ? 0.45 : c.layer === 1 ? 0.9 : 1.55);
      const wrapW = 1.4;
      const cx = ((((c.x - simTimeSec * layerSpeed) % wrapW) + wrapW) % wrapW - 0.2) * w;
      const cy = cloudBandTop + c.y * cloudBandHeight;
      const rx = c.w * w * 0.5;
      const ry = c.h * h * 0.5;

      const alphaBase =
        tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0.28
          : c.layer === 0
            ? 0.42
            : c.layer === 1
              ? 0.56
              : 0.72;

      const puffGrad = ctx.createLinearGradient(cx, cy - ry, cx, cy + ry);
      puffGrad.addColorStop(
        0,
        `rgba(${Math.round(sky.cloudTop[0] * c.shade)},${Math.round(sky.cloudTop[1] * c.shade)},${Math.round(sky.cloudTop[2] * c.shade)},${alphaBase.toFixed(2)})`
      );
      puffGrad.addColorStop(
        1,
        `rgba(${Math.round(sky.cloudBase[0])},${Math.round(sky.cloudBase[1])},${Math.round(sky.cloudBase[2])},${(alphaBase * 0.85).toFixed(2)})`
      );

      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = puffGrad;
      ctx.fill();
    }

    // 7. Aircraft wing & nacelle (wing & split modes)
    if (p.viewMode === 'wing' || p.viewMode === 'split') {
      const vibAmp =
        p.paused || tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0
          : tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'LANDING'
            ? 1.15
            : tel.phase === 'TAXI'
              ? 0.65
              : 0.35;
      const vibY =
        vibAmp > 0
          ? Math.sin(simTimeSec * 11) * vibAmp * 0.45 + Math.sin(simTimeSec * 2.1) * vibAmp * 0.85
          : 0;
      const rpmFrac =
        p.paused || tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0
          : tel.phase === 'TAXI'
            ? 0.35
            : tel.phase === 'TAKEOFF_CLIMB'
              ? 1
              : 0.8;
      drawWing(ctx, w, h, p.aircraft, sky, vibY, simTimeSec, rpmFrac);
    }
  }

  function stopLoop(): void {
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

  function startLoop(): void {
    if (rafRef.current !== null) return;
    if (!shouldAnimate()) return;

    lastTickRef.current = performance.now();

    const loop = (now: number) => {
      rafRef.current = null;
      if (!shouldAnimate()) return;

      const elapsed = now - lastDrawRef.current;
      if (elapsed >= FRAME_INTERVAL_MS || lastDrawRef.current === 0) {
        const dtSec = Math.min((now - lastTickRef.current) / 1000, 0.12);
        lastTickRef.current = now;
        animTimeRef.current += dtSec;
        lastDrawRef.current = now;
        drawScene(animTimeRef.current);
      }

      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
  }

  // Lifecycle: ResizeObserver, visibilitychange, and 30 FPS RAF loop
  useEffect(() => {
    if (viewMode === 'pure') {
      stopLoop();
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
  }, [viewMode, paused, isFullyShaded]);

  // Immediate crisp redraw when visual props change while paused
  useEffect(() => {
    if (viewMode === 'pure' || document.hidden || isFullyShaded) return;
    drawScene(animTimeRef.current);
    lastDrawRef.current = performance.now();
  }, [aircraft, telemetry, timeOfDay, viewMode, compact, origin, destination, isFullyShaded]);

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

  // Pure Mode: zero canvas, zero RAF, serene distraction-free matte instrument view
  if (viewMode === 'pure') {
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
          <div class="ff-pure__rule" aria-hidden="true" />
          <div class="ff-pure__meta">
            <span>{aircraft.shortName}</span>
            <span class="ff-pure__sep" aria-hidden="true">
              /
            </span>
            <span class="ff-pure__phase">{formatPhase(telemetry.phase)}</span>
          </div>
        </div>
      </div>
    );
  }

  const shadePct = Math.round(clampedShade * 100);
  // Subtle ambient dimming of the cabin surround as shade closes (0..0.48 alpha)
  const ambientDimOpacity = (clampedShade * 0.48).toFixed(2);

  const rootClasses = [
    'ff-window',
    `ff-window--${viewMode}`,
    compact ? 'ff-window--compact' : '',
    draggingShade ? 'ff-window--dragging-shade' : '',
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
